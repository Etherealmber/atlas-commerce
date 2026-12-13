import { handleRestoreWriteFence } from '../lib/restoreWriteFence';
import { recordBackupRunHistory } from '../lib/backupRunHistory';
import type { Env } from '../env';
import { notifyScheduledBackupFailure } from '../lib/backupFailureNotification';
import type { CronBackupJob } from '../routes/backups';
import { ensureBankStatementMatchSchema } from '../routes/bankStatementMatches';
import { ensureBillReceiptOperations } from '../lib/billReceiptAtomic';
import { restoreAtomicReplacement } from '../lib/restoreAtomicReplacement';
import { restoreStagedReplacement } from '../lib/restoreStagedReplacement';
import { afterBusinessMutation } from '../lib/delete-coord';
import { RECEIPT_RESTORE_GROUP } from '../lib/restoreReceiptGroup';
import { hashCanonicalPayload } from '../lib/idempotency';
import { safeBackupFailureCode, safeBackupFailureStage, type BackupFailureStage, type BackupSkipReason } from '../../shared/backupDiagnostics';

/** A running cron backup older than this is considered dead and may be restarted. */
const CRON_STALE_MS = 20 * 60 * 1000;
const RESTORE_RESERVATION_MS = 20 * 60 * 1000;

type RestoreJobState = {
  id: string;
  status: string;
  message?: string;
  progress?: number;
  safety_key?: string | null;
  safety_sha256?: string;
  restore_scope?: string;
  preserved_tables?: string[];
  unavailable_tables?: string[];
  absent_business_tables?: string[];
  source_key?: string;
  error?: string;
  started_at?: string;
  finished_at?: string;
  tables?: string[];
  rows?: number;
  /** R2 key of encrypted work payload (legacy jobs may refer to plaintext JSON). */
  work_key?: string | null;
  /** Next table index to process */
  table_index?: number;
  /** Ordered table names */
  table_order?: string[];
  /** Cancel requested */
  cancel?: boolean;
  start?: boolean;
  commit_started?: boolean;
  commit_payload_hash?: string;
  commit_rows?: number;
  reservation_required?: boolean;
  reservation_expires_at?: number;
  /** 'staged' publishes larger payloads from D1 staging in one transaction. */
  restore_mode?: 'atomic' | 'staged';
  /** The staged pre-image has been exported to R2 and verified. */
  safety_exported?: boolean;
  lossy_safety_tables?: string[];
};

/** Coordinates a bounded, atomic snapshot replacement and cron backups. */
export class RestoreHub {
  /** In-memory terminal state remains queryable if Durable Object row writes are throttled. */
  private cronStatusFallback: CronBackupJob | null = null;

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

    // Internal coordination primitive; application write paths are not yet enrolled.
    if (path.startsWith('/write-fence/')) return handleRestoreWriteFence(this.state, request);

    // ── Background cron backup (instance « cron-backup ») ──────────────────
    if (path === '/cron-backup/status') {
      let stored: CronBackupJob | null = null;
      try { stored = (await this.state.storage.get<CronBackupJob>('cron_job')) || null; } catch { /* use in-memory fallback */ }
      const fallback = this.cronStatusFallback;
      const job = fallback && (!stored || fallback.id === stored.id) ? fallback : stored;
      return Response.json({ success: true, data: job });
    }
    if (request.method === 'POST' && path === '/cron-backup/start') {
      const body = (await request.json().catch(() => ({}))) as { force?: boolean; skip_backup?: boolean };
      const outcome = await this.state.storage.transaction(async (txn) => {
        const prev = await txn.get<CronBackupJob>('cron_job');
        // A resumed attempt keeps started_at for history. Use its fresh attempt
        // timestamp for liveness so an old original start cannot admit a rival.
        const prevAt = Date.parse(prev?.attempt_started_at || prev?.started_at || prev?.queued_at || '') || 0;
        if (prev && (prev.status === 'running' || prev.status === 'queued') && Date.now() - prevAt < CRON_STALE_MS) {
          return { existing: prev, job: null };
        }
        const job: CronBackupJob = {
          id: `cron-${Date.now().toString(36)}`,
          status: 'queued',
          force: Boolean(body.force),
          skip_backup: Boolean(body.skip_backup),
          queued_at: new Date().toISOString(),
          attempts: 0,
        };
        await txn.put('cron_job', job);
        // Keep queue publication and the alarm atomic.
        await txn.setAlarm(Date.now() + 50);
        return { existing: null, job };
      });
      if (outcome.existing) {
        return Response.json({ success: true, already_running: true, data: outcome.existing });
      }
      this.cronStatusFallback = null;
      return Response.json({ success: true, data: outcome.job });
    }

    if (request.method === 'GET' && (path === '/' || path === '/status')) {
      const job = await this.getJob();
      return Response.json({ success: true, data: job });
    }

    // Bootstrap: store job + schedule first table
    if ((request.method === 'PUT' || request.method === 'POST') && (path === '/' || path === '/job' || path === '/start' || path === '/reserve')) {
      const body = (await request.json()) as RestoreJobState & { start?: boolean };
      if (!body?.id) {
        return Response.json({ success: false, error: 'id required' }, { status: 400 });
      }
      const outcome = await this.state.blockConcurrencyWhile(async () => {
        let prev = (await this.getJob()) || ({} as RestoreJobState);
        // Expire only jobs proven never to have started. Any job that may
        // have entered commit remains reserved regardless of elapsed time.
        if (prev.reservation_required && !prev.start && !prev.commit_started &&
            (prev.status === 'running' || prev.status === 'pending') &&
            typeof prev.reservation_expires_at === 'number' && Date.now() >= prev.reservation_expires_at) {
          prev = { ...prev, status: 'failed', error: 'RESTORE_RESERVATION_EXPIRED', message: 'Réservation expirée avant démarrage.', finished_at: new Date().toISOString() };
          await this.putJob(prev);
        }
        const managed = body.reservation_required === true;
        const initial = path === '/reserve';
        if (managed && !initial && (prev.id !== body.id || !prev.reservation_required)) {
          return { response: Response.json({ success: false, error: 'RESTORE_RESERVATION_EXPIRED' }, { status: 409 }), start: false };
        }
        if (prev.id === body.id && prev.reservation_required && !managed) {
          return { response: Response.json({ success: false, error: 'RESTORE_BUSY_OR_FINISHED' }, { status: 409 }), start: false };
        }
        if (body.start && !body.status && prev.id !== body.id) {
          return { response: Response.json({ success: false, error: 'RESTORE_BUSY_OR_FINISHED' }, { status: 409 }), start: false };
        }
        if (prev.id === body.id && prev.start && body.start && !prev.cancel && !prev.commit_started &&
            (prev.status === 'running' || prev.status === 'pending')) {
          await this.state.storage.setAlarm(Date.now() + 100);
          return { response: Response.json({ success: true, data: prev }), start: false };
        }
        if ((prev.id && prev.id !== body.id && (prev.status === 'running' || prev.status === 'pending' || prev.error === 'RESTORE_COMMIT_UNCERTAIN')) ||
            (prev.id === body.id && (prev.start || prev.commit_started || prev.cancel || prev.status === 'ok' || prev.status === 'failed'))) {
          return { response: Response.json({ success: false, error: 'RESTORE_BUSY_OR_FINISHED' }, { status: 409 }), start: false };
        }
        const { commit_started: _commitStarted, commit_payload_hash: _commitHash, commit_rows: _commitRows,
          reservation_expires_at: _expiry, safety_exported: _exported, lossy_safety_tables: _lossy, ...untrustedBody } = body;
        const next: RestoreJobState = { ...(prev.id === body.id ? prev : {}), ...untrustedBody, cancel: false };
        const start = Boolean(body.start || path === '/start');
        if (managed && !start && (next.status === 'running' || next.status === 'pending')) next.reservation_expires_at = Date.now() + RESTORE_RESERVATION_MS;
        await this.putJob(next);
        if (start) await this.state.storage.setAlarm(Date.now() + 100);
        else if (managed && next.reservation_expires_at && (next.status === 'running' || next.status === 'pending')) await this.state.storage.setAlarm(next.reservation_expires_at);
        return { response: Response.json({ success: true, data: next }), start };
      });
      if (outcome.start) {
        await this.alarm();
        return Response.json({ success: true, data: await this.getJob() });
      }
      return outcome.response;
    }

    // Force cancel
    if (request.method === 'POST' && path === '/cancel') {
      const requestBody = await request.json().catch(() => ({})) as { id?: string };
      const job = await this.getJob();
      if (!job || (requestBody.id && requestBody.id !== job.id) || job.status === 'ok' || job.status === 'failed' || (job.error === 'RESTORE_COMMIT_UNCERTAIN' || job.commit_started)) return Response.json({ success: false, error: 'RESTORE_NOT_CANCELLABLE' }, { status: 409 });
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
      const job = await this.getJob();
      if (job && (job.status === 'running' || job.status === 'pending' || job.error === 'RESTORE_COMMIT_UNCERTAIN')) {
        return Response.json({ success: false, error: 'RESTORE_BUSY_OR_UNCERTAIN' }, { status: 409 });
      }
      try { await this.state.storage.deleteAlarm(); } catch { /* */ }
      await this.state.storage.delete('job');
      return Response.json({ success: true });
    }

    return Response.json({ success: false, error: 'Not found' }, { status: 404 });
  }

  private async reportCronFailure(): Promise<void> {
    await notifyScheduledBackupFailure(this.env);
  }

  /** Atomically publish an attempt state only while its job identity and sequence still match. */
  private async writeCronJobIfCurrent(
    job: CronBackupJob,
    expectedAttempts: number,
    allowedStatuses: readonly CronBackupJob['status'][],
  ): Promise<boolean> {
    return this.state.storage.transaction(async (txn) => {
      const current = await txn.get<CronBackupJob>('cron_job');
      if (!current || current.id !== job.id || (current.attempts || 0) !== expectedAttempts || !allowedStatuses.includes(current.status)) {
        return false;
      }
      await txn.put('cron_job', job);
      return true;
    });
  }

  private async runCronBackup(cron: CronBackupJob): Promise<void> {
    const startedAt = cron.started_at || new Date().toISOString();
    const previousAttempts = cron.attempts || 0;
    const running: CronBackupJob = {
      ...cron,
      status: 'running',
      started_at: startedAt,
      attempt_started_at: new Date().toISOString(),
      attempts: previousAttempts + 1,
    };
    const recordRun = (finishedAt: string, success: boolean, result?: Record<string, unknown>) =>
      recordBackupRunHistory(this.env.DB, {
        source: 'scheduled', startedAt, finishedAt, success,
        cooldown: Boolean(cron.skip_backup), result,
      });
    const clearFallbackForThisJob = () => {
      if (this.cronStatusFallback?.id === cron.id) this.cronStatusFallback = null;
    };

    try {
      const claimed = await this.writeCronJobIfCurrent(running, previousAttempts, ['queued', 'running']);
      if (!claimed) return;
    } catch {
      const finishedAt = new Date().toISOString();
      const failed: CronBackupJob = {
        ...running,
        status: 'failed',
        finished_at: finishedAt,
        error: 'BACKUP_STORAGE_UNAVAILABLE',
        failure_code: 'BACKUP_STORAGE_UNAVAILABLE',
        failure_stage: 'status',
      };
      this.cronStatusFallback = failed;
      try {
        const persisted = await this.writeCronJobIfCurrent(failed, previousAttempts, ['queued', 'running']);
        if (!persisted) { clearFallbackForThisJob(); return; }
      } catch {
        console.error('cron_backup_status_write_unavailable');
        await recordRun(finishedAt, false, { failure_code: 'BACKUP_STORAGE_UNAVAILABLE', failure_stage: 'status' });
        await notifyScheduledBackupFailure(this.env);
        // A failed terminal write must reject the alarm so the runtime can retry.
        throw new Error('BACKUP_STORAGE_UNAVAILABLE');
      }
      await recordRun(finishedAt, false, { failure_code: 'BACKUP_STORAGE_UNAVAILABLE', failure_stage: 'status' });
      await notifyScheduledBackupFailure(this.env);
      return;
    }

    this.cronStatusFallback = running;
    let result: { success: boolean; error?: string; [key: string]: unknown };
    try {
      const { executeCronBackup } = await import('../routes/backups');
      result = await executeCronBackup(this.env, { force: cron.force, skipBackup: cron.skip_backup });
    } catch {
      const finishedAt = new Date().toISOString();
      const failed: CronBackupJob = {
        ...running,
        status: 'failed',
        finished_at: finishedAt,
        error: 'BACKUP_SCHEDULED_JOB_FAILED',
        failure_code: 'BACKUP_SCHEDULED_JOB_FAILED',
        failure_stage: 'worker_execution',
      };
      try {
        const persisted = await this.writeCronJobIfCurrent(failed, running.attempts || 0, ['running']);
        if (!persisted) { clearFallbackForThisJob(); await recordRun(finishedAt, false, { failure_code: 'BACKUP_SCHEDULED_JOB_FAILED', failure_stage: 'worker_execution' }); return; }
        this.cronStatusFallback = failed;
      } catch {
        this.cronStatusFallback = {
          ...running,
          status: 'failed',
          finished_at: finishedAt,
          error: 'BACKUP_STORAGE_UNAVAILABLE',
          failure_code: 'BACKUP_STORAGE_UNAVAILABLE',
          failure_stage: 'status',
        };
        console.error('cron_backup_status_write_unavailable');
        await recordRun(finishedAt, false, { failure_code: 'BACKUP_STORAGE_UNAVAILABLE', failure_stage: 'status' });
        await notifyScheduledBackupFailure(this.env);
        throw new Error('BACKUP_STORAGE_UNAVAILABLE');
      }
      await recordRun(finishedAt, false, { failure_code: 'BACKUP_SCHEDULED_JOB_FAILED', failure_stage: 'worker_execution' });
      await notifyScheduledBackupFailure(this.env);
      return;
    }

    const finishedAt = new Date().toISOString();
    const success = result.success === true;
    const safeCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
    const failureCode = success ? null : safeBackupFailureCode(result.failure_code) || 'BACKUP_SCHEDULED_JOB_FAILED';
    const failureStage = success ? null : safeBackupFailureStage(result.failure_stage) || 'worker_execution';
    const skipReason: BackupSkipReason = result.skip_reason === 'cooldown' || result.skip_reason === 'unchanged' ? result.skip_reason : null;
    const safeResult = {
      success,
      skipped: typeof result.skipped === 'boolean' ? result.skipped : null,
      snapshot_written: typeof result.snapshot_written === 'boolean' ? result.snapshot_written : null,
      skip_reason: skipReason,
      bytes: safeCount(result.bytes),
      changed_tables: safeCount(result.changed_tables),
      failure_code: failureCode,
      failure_stage: failureStage,
    };
    const finished: CronBackupJob = {
      ...running,
      status: success ? 'ok' : 'failed',
      finished_at: finishedAt,
      result: safeResult,
      failure_code: failureCode || undefined,
      failure_stage: failureStage || undefined,
      skip_reason: skipReason,
      error: failureCode || undefined,
    };
    try {
      const persisted = await this.writeCronJobIfCurrent(finished, running.attempts || 0, ['running']);
      if (!persisted) {
        clearFallbackForThisJob();
        await recordRun(finishedAt, success, safeResult);
        if (!success) await notifyScheduledBackupFailure(this.env);
        return;
      }
      this.cronStatusFallback = finished;
    } catch {
      // Keep a sanitized terminal fallback, and make one guarded attempt to
      // persist it. If that also fails, reject the alarm for runtime retry.
      const failed: CronBackupJob = {
        ...running,
        status: 'failed',
        finished_at: finishedAt,
        error: 'BACKUP_STORAGE_UNAVAILABLE',
        failure_code: 'BACKUP_STORAGE_UNAVAILABLE',
        failure_stage: 'status',
      };
      this.cronStatusFallback = failed;
      try {
        const persisted = await this.writeCronJobIfCurrent(failed, running.attempts || 0, ['running']);
        if (!persisted) {
          clearFallbackForThisJob();
          await recordRun(finishedAt, success, safeResult);
          if (!success) await notifyScheduledBackupFailure(this.env);
          return;
        }
      } catch {
        console.error('cron_backup_status_write_unavailable');
        await recordRun(finishedAt, success, safeResult);
        await notifyScheduledBackupFailure(this.env);
        throw new Error('BACKUP_STORAGE_UNAVAILABLE');
      }
      await recordRun(finishedAt, success, safeResult);
      await notifyScheduledBackupFailure(this.env);
      return;
    }

    await recordRun(finishedAt, success, safeResult);
    if (!success) await notifyScheduledBackupFailure(this.env);
  }

  /** Prevent start/cancel/job requests from interleaving with the transaction. */
  async alarm(): Promise<void> {
    // Backup work runs in a dedicated DO alarm, decoupled from the caller's
    // HTTP response. Its wall-time cap does not raise the Worker's CPU budget.
    // If workerd retries after a runtime interruption, the job was durably
    // marked `running`; resume it. The non-expiring D1 publication gate makes
    // an uncertain prior writer fail closed rather than letting a retry race it.
    const cron = await this.state.storage.get<CronBackupJob>('cron_job');
    if (cron && (cron.status === 'queued' || cron.status === 'running')) { await this.runCronBackup(cron); return; }
    await this.state.blockConcurrencyWhile(() => this.runAlarm());
  }

  private async finishCommittedJob(job: RestoreJobState, rows: number): Promise<void> {
    try { await afterBusinessMutation((this.env as any).CACHE, (this.env as any).MOBILE_HUB, this.env); } catch { /* best effort */ }
    if (job.restore_mode === 'staged' && !job.safety_exported) {
      // The data is committed. Do not report success, accept another restore
      // or discard the D1 pre-image until its encrypted export is verified.
      try {
        const { exportStagedRestorePreimage } = await import('../routes/backups');
        const exported = await exportStagedRestorePreimage(this.env, job.id);
        job = { ...job, safety_key: exported.key, safety_sha256: exported.sha256, safety_exported: true, lossy_safety_tables: exported.lossy_tables };
        await this.putJob({ ...job, status: 'running', error: undefined, message: 'Données restaurées ; point de sécurité exporté.', progress: 95 });
      } catch {
        await this.putJob({ ...job, status: 'running', error: 'RESTORE_SAFETY_EXPORT_PENDING', message: 'Données restaurées ; export du point de sécurité en attente (copie conservée dans D1).', progress: 95 });
        await this.state.storage.setAlarm(Date.now() + 60_000);
        return;
      }
    }
    if (job.restore_mode === 'staged') {
      try { const { discardStagedRestorePreimage } = await import('../routes/backups'); await discardStagedRestorePreimage(this.env, job.id); } catch { /* exported copy exists; D1 copy is harmless */ }
    }
    await this.putJob({ ...job, status: 'ok', error: undefined, message: job.restore_scope === 'business_preserving_security'
      ? `Terminé — restauration partielle : ${(job.table_order || []).length} tables, ${rows} lignes ; tables de sécurité et d’audit préservées ; ${(job.unavailable_tables || []).length} tables absentes du snapshot`
      : `Terminé — ${(job.table_order || []).length} tables, ${rows} lignes${job.restore_mode === 'staged' ? ' (restauration par étapes, publication atomique)' : ''}`, progress: 100,
      rows, tables: job.table_order, table_index: (job.table_order || []).length, finished_at: new Date().toISOString(), work_key: null });
    try { if (job.work_key) await (this.env as any).IMAGES?.delete(job.work_key); } catch { /* */ }
    try { await this.state.storage.deleteAlarm(); } catch { /* */ }
  }

  private async runAlarm(): Promise<void> {
    const job = await this.getJob();
    if (!job) return;
    if (job.reservation_required && !job.start && !job.commit_started && (job.status === 'running' || job.status === 'pending')) {
      if (typeof job.reservation_expires_at === 'number' && Date.now() >= job.reservation_expires_at) {
        await this.putJob({ ...job, status: 'failed', error: 'RESTORE_RESERVATION_EXPIRED', message: 'Réservation expirée avant démarrage.', finished_at: new Date().toISOString() });
      } else if (typeof job.reservation_expires_at === 'number') await this.state.storage.setAlarm(job.reservation_expires_at);
      return;
    }
    if (!job.start || job.cancel || (job.status !== 'running' && job.status !== 'pending')) return;
    const db = (this.env as any).DB as D1Database;
    const images = (this.env as any).IMAGES;
    // The job hash is stored by the hub before the transaction, never taken
    // from a retry request. A matching D1 marker proves the batch committed,
    // even if either R2 object is temporarily unavailable.
    if (job.commit_started && job.commit_payload_hash && Number.isSafeInteger(job.commit_rows) && db) {
      try {
        const marker = await db.prepare('SELECT payload_hash FROM restore_atomic_commits WHERE job_id = ?').bind(job.id).first() as { payload_hash: string } | null;
        if (marker) {
          if (marker.payload_hash !== job.commit_payload_hash) throw new Error('marker mismatch');
          await this.finishCommittedJob(job, job.commit_rows!);
          return;
        }
      } catch {
        await this.putJob({ ...job, status: 'running', error: 'RESTORE_COMMIT_UNCERTAIN', message: 'Résultat incertain : vérification du commit programmée.' });
        await this.state.storage.setAlarm(Date.now() + 5000);
        return;
      }
    }
    if (!db || !job.work_key || !images) {
      if (job.commit_started) {
        await this.putJob({ ...job, status: 'running', error: 'RESTORE_COMMIT_UNCERTAIN', message: 'Résultat incertain : nouvelle vérification programmée.' });
        await this.state.storage.setAlarm(Date.now() + 5000);
        return;
      }
      await this.putJob({ ...job, status: 'failed', error: 'ENV', message: 'Environnement restore incomplet (DB/R2)', progress: 100, finished_at: new Date().toISOString() });
      return;
    }
    // A job left midway by the older table-at-a-time implementation cannot be
    // safely resumed as an atomic replacement.
    if (Number(job.table_index || 0) !== 0) {
      await this.putJob({ ...job, status: 'failed', error: 'RESTORE_LEGACY_PARTIAL', message: 'Ancienne restauration partielle : vérification manuelle requise.', progress: 100, finished_at: new Date().toISOString() });
      return;
    }
    let tables: Record<string, unknown>;
    try {
      const obj = await images.get(job.work_key);
      if (!obj) throw new Error('missing');
      if (job.work_key.endsWith('.abk')) {
        const { decryptRestoreWork } = await import('../routes/backups');
        tables = await decryptRestoreWork(this.env, job.id, await obj.arrayBuffer());
      } else {
        // Finish jobs handed off by an older deployment; never use this path
        // for new encrypted work objects.
        const payload = await obj.json();
        if (!payload?.tables || typeof payload.tables !== 'object' || Array.isArray(payload.tables)) throw new Error('invalid');
        tables = payload.tables;
      }
    } catch {
      if (job.commit_started) {
        await this.putJob({ ...job, status: 'running', error: 'RESTORE_COMMIT_UNCERTAIN', message: 'Résultat incertain : payload indisponible ; nouvelle vérification programmée.' });
        await this.state.storage.setAlarm(Date.now() + 5000);
        return;
      }
      await this.putJob({ ...job, status: 'failed', error: 'RESTORE_PAYLOAD_INVALID', message: 'Payload de travail introuvable ou illisible', progress: 100, finished_at: new Date().toISOString() });
      return;
    }
    let result: { rows: number; alreadyApplied: boolean };
    let commitJob = job;
    try {
      if (Array.isArray(tables.bank_statement_matches) || Array.isArray(tables.bank_statement_match_events)) await ensureBankStatementMatchSchema(db);
      if (RECEIPT_RESTORE_GROUP.some(t => (job.table_order || []).includes(t))) await ensureBillReceiptOperations(db);
      const { ALLOWED_RESTORE_TABLES, readPreRestoreBackupEvidence } = await import('../routes/backups');
      const staged = job.restore_mode === 'staged';
      const expected = staged ? null : await readPreRestoreBackupEvidence(this.env, job.safety_key || '', job.safety_sha256 || '');
      const absent = job.restore_scope === 'business_preserving_security' ? job.absent_business_tables : [];
      if (!Array.isArray(absent) || absent.some(t => typeof t !== 'string' || !ALLOWED_RESTORE_TABLES.has(t))) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
      if (!job.commit_started && absent.length) {
        const { diagnoseNonemptyOmittedTables } = await import('../lib/restoreSnapshotGuard');
        await diagnoseNonemptyOmittedTables(db, absent);
      }
      const hash = await hashCanonicalPayload({ order: job.table_order || [], tables });
      if (job.commit_started && job.commit_payload_hash && job.commit_payload_hash !== hash) throw new Error('RESTORE_COMMIT_UNCERTAIN');
      if (!job.commit_started) {
        // Ensure future marker reads can distinguish an absent marker from an
        // unavailable database even if the isolate stops before the batch.
        await db.prepare('CREATE TABLE IF NOT EXISTS restore_atomic_commits (job_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL)').run();
        commitJob = { ...job, commit_payload_hash: hash, commit_rows: (job.table_order || []).reduce((n, t) => n + (Array.isArray(tables[t]) ? (tables[t] as unknown[]).length : 0), 0) };
      }
      commitJob = { ...commitJob, status: 'running', commit_started: true, message: staged ? 'Préparation par étapes puis publication atomique…' : 'Restauration atomique des tables…', progress: 30 };
      await this.putJob(commitJob);
      result = staged
        ? await restoreStagedReplacement(db, job.id, job.table_order || [], tables, ALLOWED_RESTORE_TABLES, { absent })
        : await restoreAtomicReplacement(db, job.id, job.table_order || [], tables, ALLOWED_RESTORE_TABLES, { ...expected!, absent });
    } catch (error: unknown) {
      const code = String((error as Error)?.message || 'RESTORE_FAILED');
      if (code === 'RESTORE_COMMIT_UNCERTAIN' || (job.commit_started && code !== 'RESTORE_BATCH_FAILED' && code !== 'RESTORE_FOREIGN_KEY_CONSTRAINT')) {
        // Do not report failure or repeat a possibly committed restore without
        // reading its marker. The scheduled alarm may check again safely.
        await this.putJob({ ...commitJob, status: 'running', commit_started: true, error: 'RESTORE_COMMIT_UNCERTAIN', message: 'Résultat incertain : vérification avant toute nouvelle tentative.', progress: 90 });
        await this.state.storage.setAlarm(Date.now() + 5000);
        return;
      }
      await this.putJob({ ...job, status: 'failed', error: code.startsWith('RESTORE_') ? code : 'RESTORE_BATCH_FAILED', message: 'Restauration refusée ou annulée sans écriture partielle ; vérifiez le snapshot et le point de sécurité.', progress: 100, finished_at: new Date().toISOString() });
      return;
    }
    await this.finishCommittedJob(commitJob, result.rows);
  }
}
