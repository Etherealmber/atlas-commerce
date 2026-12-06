import type { Env } from '../env';
import type { CronBackupJob } from '../routes/backups';
import { ensureBankStatementMatchSchema } from '../routes/bankStatementMatches';
import { ensureBillReceiptOperations } from '../lib/billReceiptAtomic';

/** A running cron backup older than this is considered dead and may be restarted. */
const CRON_STALE_MS = 20 * 60 * 1000;

type RestoreJobState = {
  id: string;
  status: string;
  message?: string;
  progress?: number;
  safety_key?: string | null;
  source_key?: string;
  error?: string;
  started_at?: string;
  finished_at?: string;
  tables?: string[];
  rows?: number;
  /** R2 key of decrypted work payload JSON */
  work_key?: string | null;
  /** Next table index to process */
  table_index?: number;
  /** Ordered table names */
  table_order?: string[];
  /** Cancel requested */
  cancel?: boolean;
};

const BATCH = 40;

function tableLabelFr(table: string): string {
  const map: Record<string, string> = {
    products: 'Produits',
    clients: 'Clients',
    vendors: 'Fournisseurs',
    invoices: 'Factures',
    invoice_items: 'Lignes de facture',
    quotes: 'Devis',
    bills: 'Achats',
    bill_items: 'Lignes d’achat',
    product_units: 'Unités produit',
    product_categories: 'Catégories produit',
    product_catalog: 'Catalogue',
    categories: 'Catégories',
    units: 'Unités',
    audit_log: 'Journal d’audit',
    expenses: 'Dépenses',
    app_config: 'Configuration',
    company_settings: 'Société',
    stock_locations: 'Entrepôts',
    stock_movements: 'Mouvements de stock',
  };
  return map[table] || table;
}

/**
 * Durable Object that owns restore progress AND drives one-table-at-a-time execution
 * via alarms so large backups never blow a single Worker waitUntil/CPU budget.
 */
export class RestoreHub {
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  private async putJob(job: RestoreJobState): Promise<void> {
    await this.state.storage.put('job', job);
    if (job.id) await this.state.storage.put('latest_id', job.id);
    try {
      const cache = (this.env as any).CACHE;
      if (cache && job.id) {
        await cache.put(`restore_job:${job.id}`, JSON.stringify(job), { expirationTtl: 3600 * 6 });
        await cache.put('restore_job:latest', job.id, { expirationTtl: 3600 * 6 });
      }
    } catch { /* */ }
  }

  private async getJob(): Promise<RestoreJobState | null> {
    return (await this.state.storage.get<RestoreJobState>('job')) || null;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // ── Background cron backup (instance « cron-backup ») ──────────────────
    if (path === '/cron-backup/status') {
      return Response.json({ success: true, data: (await this.state.storage.get<CronBackupJob>('cron_job')) || null });
    }
    if (request.method === 'POST' && path === '/cron-backup/start') {
      const body = (await request.json().catch(() => ({}))) as { force?: boolean; skip_backup?: boolean };
      const prev = await this.state.storage.get<CronBackupJob>('cron_job');
      const prevAt = Date.parse(prev?.started_at || prev?.queued_at || '') || 0;
      if (prev && (prev.status === 'running' || prev.status === 'queued') && Date.now() - prevAt < CRON_STALE_MS) {
        return Response.json({ success: true, already_running: true, data: prev });
      }
      const job: CronBackupJob = {
        id: `cron-${Date.now().toString(36)}`,
        status: 'queued',
        force: Boolean(body.force),
        skip_backup: Boolean(body.skip_backup),
        queued_at: new Date().toISOString(),
        attempts: 0,
      };
      await this.state.storage.put('cron_job', job);
      // Run right after this response: the alarm has its own 15-minute budget.
      await this.state.storage.setAlarm(Date.now() + 50);
      return Response.json({ success: true, data: job });
    }

    if (request.method === 'GET' && (path === '/' || path === '/status')) {
      const job = await this.getJob();
      return Response.json({ success: true, data: job });
    }

    // Bootstrap: store job + schedule first table
    if ((request.method === 'PUT' || request.method === 'POST') && (path === '/' || path === '/job' || path === '/start')) {
      const body = (await request.json()) as RestoreJobState & { start?: boolean };
      if (!body?.id) {
        return Response.json({ success: false, error: 'id required' }, { status: 400 });
      }
      const prev = (await this.getJob()) || ({} as RestoreJobState);
      const next: RestoreJobState = { ...(prev.id === body.id ? prev : {}), ...body, cancel: false };
      await this.putJob(next);
      if (body.start || path === '/start') {
        // Process first table inline so UI leaves 20% immediately, then alarm for the rest
        try {
          await this.alarm();
        } catch {
          await this.state.storage.setAlarm(Date.now() + 100);
        }
      }
      return Response.json({ success: true, data: await this.getJob() });
    }

    // Force cancel
    if (request.method === 'POST' && path === '/cancel') {
      const job = await this.getJob();
      if (job) {
        const finished = new Date().toISOString();
        const failed: RestoreJobState = {
          ...job,
          status: 'failed',
          message: 'Restauration annulée',
          error: 'CANCELLED',
          progress: 100,
          finished_at: finished,
          cancel: true,
        };
        await this.putJob(failed);
        try { await this.state.storage.deleteAlarm(); } catch { /* */ }
        // Cleanup work payload
        try {
          if (job.work_key && (this.env as any).IMAGES) {
            await (this.env as any).IMAGES.delete(job.work_key);
          }
        } catch { /* */ }
      }
      return Response.json({ success: true });
    }

    if (request.method === 'DELETE') {
      try { await this.state.storage.deleteAlarm(); } catch { /* */ }
      await this.state.storage.delete('job');
      return Response.json({ success: true });
    }

    return Response.json({ success: false, error: 'Not found' }, { status: 404 });
  }

  private async runCronBackup(cron: CronBackupJob): Promise<void> {
    const running: CronBackupJob = { ...cron, status: 'running', started_at: new Date().toISOString(), attempts: (cron.attempts || 0) + 1 };
    await this.state.storage.put('cron_job', running);
    try {
      const { executeCronBackup } = await import('../routes/backups');
      const result = await executeCronBackup(this.env, { force: cron.force, skipBackup: cron.skip_backup });
      await this.state.storage.put('cron_job', {
        ...running,
        status: result.success ? 'ok' : 'failed',
        finished_at: new Date().toISOString(),
        result: { ...result, data: undefined },
        error: result.success ? undefined : String(result.error || 'Backup failed').slice(0, 300),
      } satisfies CronBackupJob);
    } catch (e: unknown) {
      // Never rethrow: a throwing alarm is retried by the runtime, which would
      // re-read the whole database several times in a row.
      await this.state.storage.put('cron_job', {
        ...running,
        status: 'failed',
        finished_at: new Date().toISOString(),
        error: String((e as Error)?.message || e).slice(0, 300),
      } satisfies CronBackupJob);
    }
  }

  /** Alarm: process exactly one table, then schedule next. */
  async alarm(): Promise<void> {
    const cron = await this.state.storage.get<CronBackupJob>('cron_job');
    if (cron && cron.status === 'queued') {
      await this.runCronBackup(cron);
      return;
    }
    const job = await this.getJob();
    if (!job || job.cancel || job.status === 'ok' || job.status === 'failed') return;
    if (job.status !== 'running' && job.status !== 'pending') return;

    const order = job.table_order || [];
    let index = Number(job.table_index || 0);
    const total = Math.max(1, order.length);
    const db = (this.env as any).DB as D1Database;
    const images = (this.env as any).IMAGES;

    if (!db || !job.work_key || !images) {
      await this.putJob({
        ...job,
        status: 'failed',
        message: 'Environnement restore incomplet (DB/R2)',
        error: 'ENV',
        progress: 100,
        finished_at: new Date().toISOString(),
      });
      return;
    }

    // Load work payload (decrypted tables JSON)
    let payload: any = null;
    try {
      const obj = await images.get(job.work_key);
      if (!obj) throw new Error('work payload missing');
      payload = await obj.json();
    } catch (e: any) {
      await this.putJob({
        ...job,
        status: 'failed',
        message: 'Payload de travail introuvable ou illisible',
        error: String(e?.message || e),
        progress: 100,
        finished_at: new Date().toISOString(),
      });
      return;
    }

    const tables = payload?.tables || {};

    // Done?
    if (index >= order.length) {
      try { await images.delete(job.work_key); } catch { /* */ }
      try {
        // Invalidate caches after full restore
        const cache = (this.env as any).CACHE;
        if (cache) {
          // best-effort: mark mutation
          await cache.put('biz_mutated_at', new Date().toISOString(), { expirationTtl: 86400 });
        }
      } catch { /* */ }
      await this.putJob({
        ...job,
        status: 'ok',
        message: `Terminé — ${(job.tables?.length || order.length)} tables, ${job.rows || 0} lignes`,
        progress: 100,
        finished_at: new Date().toISOString(),
        work_key: null,
      });
      return;
    }

    // Initialize every requested lazy operational schema before the first write,
    // so an unavailable schema cannot be discovered after other tables changed.
    if (index === 0) {
      try {
        if (Array.isArray(tables.bank_statement_matches) || Array.isArray(tables.bank_statement_match_events)) await ensureBankStatementMatchSchema(db);
        if (Array.isArray(tables.bill_receipt_operations) || Array.isArray(tables.bill_receipt_lines) || Array.isArray(tables.bill_receipt_reversals)) await ensureBillReceiptOperations(db);
      } catch {
        await this.putJob({ ...job, status: 'failed', error: 'RESTORE_SCHEMA_UNAVAILABLE', message: 'Initialisation des tables de restauration impossible.', progress: 100, finished_at: new Date().toISOString() });
        return;
      }
    }
    const table = order[index];
    if (!Array.isArray(tables[table])) {
      await this.putJob({ ...job, status: 'failed', table_index: index, error: 'RESTORE_TABLE_MISSING', message: 'Table absente du snapshot ; restauration potentiellement partielle.', progress: 100, finished_at: new Date().toISOString() });
      return;
    }
    const data = tables[table] as any[];
    const label = tableLabelFr(table);
    const basePct = Math.min(92, Math.round(18 + ((index + 1) / total) * 74));
    let rows = Number(job.rows || 0);
    const restoredTables = [...(job.tables || [])];

    await this.putJob({
      ...job,
      status: 'running',
      message: `Restauration « ${label} » (${index + 1}/${total})…`,
      progress: basePct,
      table_index: index,
    });

    if (!data.length) {
      // An explicitly present empty array replaces the table with no rows.
      try {
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) throw new Error('Invalid table');
        await db.prepare(`DELETE FROM ${table}`).run();
      } catch {
        await this.putJob({ ...job, status: 'failed', table_index: index, rows, error: 'RESTORE_TABLE_FAILED', message: `Échec de « ${label} » ; restauration potentiellement partielle.`, progress: 100, finished_at: new Date().toISOString() });
        return;
      }
      index += 1;
      await this.putJob({ ...job, status: 'running', table_index: index, tables: [...restoredTables, table], message: `« ${label} » vidé — suivant…`, progress: basePct, rows });
      await this.state.storage.setAlarm(Date.now() + 30);
      return;
    }

    const sample = data[0];
    const identifier = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
    if (!identifier.test(table) || !sample || typeof sample !== 'object' || Array.isArray(sample) ||
        !Object.keys(sample).length || Object.keys(sample).some(c => !identifier.test(c))) {
      await this.putJob({ ...job, status: 'failed', error: 'RESTORE_INVALID_TABLE', message: 'Données de restauration invalides ; vérification manuelle requise.', progress: 100, finished_at: new Date().toISOString() });
      return;
    }

    const cols = Object.keys(sample);
    let tableRows = 0;

    try {
      const placeholders = cols.map(() => '?').join(',');
      const colList = cols.join(', ');
      const sql = `INSERT INTO ${table} (${colList}) VALUES (${placeholders})`;

      for (let i = 0; i < data.length; i += BATCH) {
        // Re-check cancel between batches
        const live = await this.getJob();
        if (live?.cancel) return;

        const chunk = data.slice(i, i + BATCH);
        // Deletion and the first chunk are one transaction: a bad first row or
        // a missing table cannot wipe the destination. Later chunks can still
        // leave a partial table, so any failure must stop the entire job.
        const stmts: D1PreparedStatement[] = i === 0 ? [db.prepare(`DELETE FROM ${table}`)] : [];
        for (const row of chunk) {
          if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid restore row');
          const vals = cols.map((c) => (row[c] === undefined ? null : row[c]));
          stmts.push(db.prepare(sql).bind(...vals));
        }
        const results = await db.batch(stmts);
        if (Array.isArray(results) && results.some(result => (result as { success?: boolean })?.success === false)) throw new Error('Restore batch failed');
        tableRows += chunk.length;
        rows += chunk.length;

        // Mid-table progress for large tables
        if (data.length > BATCH * 2 && i + BATCH < data.length) {
          const frac = (i + BATCH) / data.length;
          await this.putJob({
            ...job,
            status: 'running',
            table_index: index,
            rows,
            message: `Restauration « ${label} »… ${Math.min(data.length, i + BATCH)}/${data.length}`,
            progress: Math.min(94, basePct + Math.round(frac * 3)),
          });
        }
      }

      restoredTables.push(table);
      index += 1;
      await this.putJob({
        ...job,
        status: 'running',
        table_index: index,
        tables: restoredTables,
        rows,
        message: `« ${label} » restauré (${tableRows} lignes)`,
        progress: Math.min(96, basePct + 2),
      });
    } catch {
      await this.putJob({
        ...job, status: 'failed', table_index: index, rows,
        message: `Échec de « ${label} » — restauration potentiellement partielle ; vérification manuelle requise.`,
        error: 'RESTORE_TABLE_FAILED', progress: 100, finished_at: new Date().toISOString(),
      });
      return;
    }

    // Schedule next table (or finalization)
    await this.state.storage.setAlarm(Date.now() + 40);
  }
}
