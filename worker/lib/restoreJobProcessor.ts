import { shadowRestoreRow, shadowRestoreSelection, shadowRestoreSize } from './rustShadowDiagnostics';
import { ensureBankStatementMatchSchema } from '../routes/bankStatementMatches';
import { ensureBillReceiptOperations } from './billReceiptAtomic';
import { assertAtomicRestoreSize, restoreAtomicReplacement, restoreTableColumns, MAX_ROWS, MAX_BYTES, SECURITY_SENSITIVE_TABLES, validateRestoreSelection, validatedRestoreRow } from './restoreAtomicReplacement';
import { assertStagedRestoreSize, STAGED_MAX_ROWS, STAGED_MAX_BYTES, restoreStagedReplacement } from './restoreStagedReplacement';
import { RECEIPT_HISTORY_TABLES, RECEIPT_RESTORE_GROUP } from './restoreReceiptGroup';
import { hashCanonicalPayload } from './idempotency';
import { afterBusinessMutation } from './delete-coord';
import { recordBackupRunHistory } from './backupRunHistory';
import { notifyScheduledBackupFailure } from './backupFailureNotification';
import { safeBackupFailureCode, safeBackupFailureDetail, safeBackupFailureReason, safeBackupFailureStage, type BackupFailureDetail, type BackupFailureReason, type BackupSkipReason } from '../../shared/backupDiagnostics';
import {
  boundedCoordinatorCall,
  createRestoreCoordinatorActor,
  type CoordinatorBackupJob,
  type RestoreCoordinatorActor,
  type RestoreJobState,
  type RestoreCoordinatorClientFactory,
} from './restoreCoordinator';
import { executeCronBackup, type CronBackupJob } from '../routes/backups';

const COORDINATOR_TIMEOUT_MS = 8_000;

type ClaimedJob = {
  id: string;
  lease_token: string;
};

type RestoreTask = ClaimedJob & { job: RestoreJobState };
type BackupTask = ClaimedJob & { job: CoordinatorBackupJob };

async function renew(actor: RestoreCoordinatorActor, task: ClaimedJob, kind: 'restore' | 'backup'): Promise<void> {
  const result = await boundedCoordinatorCall(actor.renewLease({ kind, id: task.id, lease_token: task.lease_token }), COORDINATOR_TIMEOUT_MS);
  if (result.ok !== true) throw new Error(kind === 'restore' ? 'RESTORE_LEASE_LOST' : 'BACKUP_LEASE_LOST');
}

async function updateRestore(
  actor: RestoreCoordinatorActor,
  task: RestoreTask,
  patch: Partial<RestoreJobState>,
): Promise<RestoreJobState> {
  const result = await boundedCoordinatorCall(actor.updateRestoreFromWorker({
    id: task.id,
    lease_token: task.lease_token,
    patch,
  }), COORDINATOR_TIMEOUT_MS);
  if (result.ok !== true || !result.data) throw new Error(result.code || 'RESTORE_COORDINATOR_UPDATE_FAILED');
  task.job = result.data;
  return result.data;
}

async function retryRestore(
  actor: RestoreCoordinatorActor,
  task: RestoreTask,
  patch: Partial<RestoreJobState>,
  delayMs = 5_000,
): Promise<void> {
  try {
    await boundedCoordinatorCall(actor.retryRestore({
      id: task.id,
      lease_token: task.lease_token,
      patch,
      delay_ms: delayMs,
    }), COORDINATOR_TIMEOUT_MS);
  } catch { console.error('restore_coordinator_retry_unavailable'); }
}

async function finishRestore(
  actor: RestoreCoordinatorActor,
  task: RestoreTask,
  patch: Partial<RestoreJobState> & { status: 'ok' | 'failed' },
): Promise<void> {
  const result = await boundedCoordinatorCall(actor.finishRestore({
    id: task.id,
    lease_token: task.lease_token,
    patch,
  }), COORDINATOR_TIMEOUT_MS);
  if (result.ok !== true) throw new Error(result.code || 'RESTORE_COORDINATOR_FINISH_FAILED');
}

async function finishCommittedJob(
  env: any,
  actor: RestoreCoordinatorActor,
  task: RestoreTask,
  rows: number,
): Promise<void> {
  const job = task.job;
  try { await afterBusinessMutation(env.CACHE, env); } catch { /* best effort */ }
  if (job.restore_mode === 'staged' && !job.safety_exported) {
    try {
      await renew(actor, task, 'restore');
      const { exportStagedRestorePreimage } = await import('../routes/backups');
      const exported = await exportStagedRestorePreimage(env, job.id);
      const next = await updateRestore(actor, task, {
        safety_key: exported.key,
        safety_sha256: exported.sha256,
        safety_exported: true,
        lossy_safety_tables: exported.lossy_tables,
        status: 'running',
        error: null,
        message: 'Données restaurées ; point de sécurité exporté.',
        progress: 95,
      });
      task.job = next;
    } catch {
      await retryRestore(actor, task, {
        status: 'running',
        error: 'RESTORE_SAFETY_EXPORT_PENDING',
        message: 'Données restaurées ; export du point de sécurité en attente (copie conservée dans D1).',
        progress: 95,
      }, 60_000);
      return;
    }
  }
  if (job.restore_mode === 'staged') {
    try {
      const { discardStagedRestorePreimage } = await import('../routes/backups');
      await discardStagedRestorePreimage(env, job.id);
    } catch { /* exported copy exists; D1 copy is harmless */ }
  }
  const count = Array.isArray(job.table_order) ? job.table_order.length : 0;
  // Old and staged jobs can predate the marker table. A failed lookup is not
  // interpreted as no-op; the caller preserves commit-uncertain retry behavior.
  let noChange = false;
  if (job.restore_mode !== 'staged' && env.DB) {
    const exists = await env.DB.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='restore_atomic_noops'").first();
    if (exists) noChange = !!await env.DB.prepare('SELECT job_id FROM restore_atomic_noops WHERE job_id = ?').bind(job.id).first();
  }
  const message = noChange
    ? 'Aucune donnée métier modifiée — choisissez un autre point de restauration si nécessaire.'
    : job.restore_scope === 'business_preserving_security'
    ? `Terminé — restauration partielle : ${count} tables, ${rows} lignes ; tables de sécurité et d’audit préservées ; ${(job.unavailable_tables || []).length} tables absentes du snapshot`
    : `Terminé — ${count} tables, ${rows} lignes${job.restore_mode === 'staged' ? ' (restauration par étapes, publication atomique)' : ''}`;
  await finishRestore(actor, task, {
    status: 'ok',
    error: null,
    message,
    progress: 100,
    rows,
    tables: job.table_order,
    table_index: count,
    finished_at: new Date().toISOString(),
    work_key: null,
  });
  try { if (job.work_key) await env.IMAGES?.delete(job.work_key); } catch { /* */ }
}

/** One durable restore attempt, claimed and fenced by the Rivet coordinator. */
export async function processRestoreTask(
  env: any,
  actor: RestoreCoordinatorActor,
  claimed: { job: RestoreJobState; lease_token: string },
): Promise<void> {
  const task: RestoreTask = { id: claimed.job.id, job: claimed.job, lease_token: claimed.lease_token };
  if (!task.id || !task.lease_token) throw new Error('RESTORE_CLAIM_INVALID');
  try {
    await renew(actor, task, 'restore');
    const job = task.job;
    const db = env.DB as D1Database | undefined;
    const images = env.IMAGES;
    if (job.commit_started && job.commit_payload_hash && Number.isSafeInteger(job.commit_rows) && db) {
      try {
        const marker = await db.prepare('SELECT payload_hash FROM restore_atomic_commits WHERE job_id = ?').bind(job.id).first() as { payload_hash: string } | null;
        if (marker) {
          if (marker.payload_hash !== job.commit_payload_hash) throw new Error('marker mismatch');
          await finishCommittedJob(env, actor, task, Number(job.commit_rows));
          return;
        }
      } catch {
        await retryRestore(actor, task, {
          status: 'running',
          error: 'RESTORE_COMMIT_UNCERTAIN',
          message: 'Résultat incertain : vérification du commit programmée.',
        });
        return;
      }
    }
    if (!db || !job.work_key || !images) {
      if (job.commit_started) {
        await retryRestore(actor, task, {
          status: 'running', error: 'RESTORE_COMMIT_UNCERTAIN',
          message: 'Résultat incertain : nouvelle vérification programmée.',
        });
        return;
      }
      await finishRestore(actor, task, {
        status: 'failed', error: 'ENV', message: 'Environnement restore incomplet (DB/R2)', progress: 100,
        finished_at: new Date().toISOString(),
      });
      return;
    }
    if (Number(job.table_index || 0) !== 0) {
      await finishRestore(actor, task, {
        status: 'failed', error: 'RESTORE_LEGACY_PARTIAL',
        message: 'Ancienne restauration partielle : vérification manuelle requise.', progress: 100,
        finished_at: new Date().toISOString(),
      });
      return;
    }

    let tables: Record<string, unknown>;
    try {
      const obj = await images.get(job.work_key);
      if (!obj) throw new Error('missing');
      if (job.work_key.endsWith('.abk')) {
        const { decryptRestoreWork } = await import('../routes/backups');
        tables = await decryptRestoreWork(env, job.id, await obj.arrayBuffer());
      } else {
        const payload = await obj.json();
        if (!payload?.tables || typeof payload.tables !== 'object' || Array.isArray(payload.tables)) throw new Error('invalid');
        tables = payload.tables;
      }
    } catch {
      if (job.commit_started) {
        await retryRestore(actor, task, {
          status: 'running', error: 'RESTORE_COMMIT_UNCERTAIN',
          message: 'Résultat incertain : payload indisponible ; nouvelle vérification programmée.',
        });
        return;
      }
      await finishRestore(actor, task, {
        status: 'failed', error: 'RESTORE_PAYLOAD_INVALID',
        message: 'Payload de travail introuvable ou illisible', progress: 100,
        finished_at: new Date().toISOString(),
      });
      return;
    }

    let commitJob = job;
    try {
      if (Array.isArray(tables.bank_statement_matches) || Array.isArray(tables.bank_statement_match_events)) await ensureBankStatementMatchSchema(db);
      if (RECEIPT_RESTORE_GROUP.some(table => (job.table_order || []).includes(table))) await ensureBillReceiptOperations(db);
      const { ALLOWED_RESTORE_TABLES, ACCOUNT_SCRUB_TABLES, readPreRestoreBackupEvidence } = await import('../routes/backups');
      const order = job.table_order || [];
      const staged = job.restore_mode === 'staged';
      try { validateRestoreSelection(job.id, order, tables, ALLOWED_RESTORE_TABLES); }
      catch (error) {
        shadowRestoreSelection(env, job.id, order, tables, ALLOWED_RESTORE_TABLES, SECURITY_SENSITIVE_TABLES, RECEIPT_RESTORE_GROUP, RECEIPT_HISTORY_TABLES, error);
        throw error;
      }
      shadowRestoreSelection(env, job.id, order, tables, ALLOWED_RESTORE_TABLES, SECURITY_SENSITIVE_TABLES, RECEIPT_RESTORE_GROUP, RECEIPT_HISTORY_TABLES, null);
      if (order.some(table => ACCOUNT_SCRUB_TABLES.has(table))) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
      try {
        if (staged) assertStagedRestoreSize(order, tables);
        else assertAtomicRestoreSize(order, tables);
      } catch (error) {
        if (error instanceof Error && error.message === 'RESTORE_TOO_LARGE') shadowRestoreSize(env, order, tables, staged ? STAGED_MAX_ROWS : MAX_ROWS, staged ? STAGED_MAX_BYTES : MAX_BYTES, false);
        throw error;
      }
      shadowRestoreSize(env, order, tables, staged ? STAGED_MAX_ROWS : MAX_ROWS, staged ? STAGED_MAX_BYTES : MAX_BYTES, true);
      if (!staged) {
        // Validate row shape against the current schema before setting the
        // durable commit fence. The replacement repeats this inside its own
        // bounded execution path and transaction guards remain authoritative.
        for (const table of order) {
          const columns = await restoreTableColumns(db, table);
          for (const row of tables[table] as unknown[]) {
            try { validatedRestoreRow(row, columns); }
            catch (error) { shadowRestoreRow(env, row, columns, false); throw error; }
            shadowRestoreRow(env, row, columns, true);
          }
        }
      }
      const expected = staged ? null : await readPreRestoreBackupEvidence(env, job.safety_key || '', job.safety_sha256 || '');
      const absent = job.restore_scope === 'business_preserving_security' ? job.absent_business_tables : [];
      if (!Array.isArray(absent) || absent.some(table => typeof table !== 'string' || !ALLOWED_RESTORE_TABLES.has(table))) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
      if (!job.commit_started && absent.length) {
        const { diagnoseNonemptyOmittedTables } = await import('./restoreSnapshotGuard');
        await diagnoseNonemptyOmittedTables(db, absent);
      }
      const hash = await hashCanonicalPayload({ order, tables });
      if (job.commit_started && job.commit_payload_hash && job.commit_payload_hash !== hash) throw new Error('RESTORE_COMMIT_UNCERTAIN');
      const commitRows = order.reduce((count, table) => count + (Array.isArray(tables[table]) ? (tables[table] as unknown[]).length : 0), 0);
      if (!job.commit_started) {
        await db.prepare('CREATE TABLE IF NOT EXISTS restore_atomic_commits (job_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL)').run();
      }
      await renew(actor, task, 'restore');
      const commitPatch = {
        status: 'running' as const,
        commit_started: true,
        commit_payload_hash: hash,
        commit_rows: commitRows,
        message: staged ? 'Préparation par étapes puis publication atomique…' : 'Restauration atomique des tables…',
        progress: 30,
      };
      const commitResult = await boundedCoordinatorCall(actor.updateRestoreFromWorker({
        id: job.id, lease_token: task.lease_token, patch: commitPatch,
      }), COORDINATOR_TIMEOUT_MS);
      if (commitResult.ok !== true || !commitResult.data) throw new Error(commitResult.code || 'RESTORE_COMMIT_COORDINATOR_UNAVAILABLE');
      commitJob = commitResult.data;
      task.job = commitJob;
      const result = staged
        ? await restoreStagedReplacement(db, job.id, job.table_order || [], tables, ALLOWED_RESTORE_TABLES, { absent, shadowEnv: env })
        : await restoreAtomicReplacement(db, job.id, job.table_order || [], tables, ALLOWED_RESTORE_TABLES, { ...expected!, absent });
      await finishCommittedJob(env, actor, task, result.rows);
    } catch (error: unknown) {
      const code = String((error as Error)?.message || 'RESTORE_FAILED');
      const commitAttempted = commitJob.commit_started === true || code === 'RESTORE_COMMIT_COORDINATOR_UNAVAILABLE' || code === 'RESTORE_LEASE_LOST';
      if (code === 'RESTORE_LEASE_LOST') return;
      if (code === 'RESTORE_COMMIT_UNCERTAIN' || (commitAttempted && code !== 'RESTORE_BATCH_FAILED' && code !== 'RESTORE_FOREIGN_KEY_CONSTRAINT')) {
        await retryRestore(actor, task, {
          status: 'running', commit_started: true,
          error: 'RESTORE_COMMIT_UNCERTAIN',
          message: 'Résultat incertain : vérification avant toute nouvelle tentative.', progress: 90,
        });
        return;
      }
      await finishRestore(actor, task, {
        status: 'failed',
        error: code.startsWith('RESTORE_') ? code : 'RESTORE_BATCH_FAILED',
        message: 'Restauration refusée ou annulée sans écriture partielle ; vérifiez le snapshot et le point de sécurité.',
        progress: 100,
        finished_at: new Date().toISOString(),
      });
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'RESTORE_LEASE_LOST') return;
    const uncertain = task.job.commit_started === true || (error instanceof Error && /COMMIT|COORDINATOR/i.test(error.message));
    await retryRestore(actor, task, {
      status: 'running',
      ...(uncertain ? { commit_started: true, error: 'RESTORE_COMMIT_UNCERTAIN', message: 'Résultat incertain : vérification avant toute nouvelle tentative.' } : {}),
    });
  }
}

function safeBackupResult(result: Record<string, unknown>, success: boolean): {
  success: boolean;
  skipped: boolean | null;
  snapshot_written: boolean | null;
  skip_reason: BackupSkipReason;
  bytes: number | null;
  changed_tables: number | null;
  failure_code: string | null;
  failure_stage: string | null;
  failure_reason: BackupFailureReason | null;
  failure_detail: BackupFailureDetail | null;
} {
  const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  const skipReason: BackupSkipReason = result.skip_reason === 'cooldown' || result.skip_reason === 'unchanged' ? result.skip_reason : null;
  return {
    success,
    skipped: typeof result.skipped === 'boolean' ? result.skipped : null,
    snapshot_written: typeof result.snapshot_written === 'boolean' ? result.snapshot_written : null,
    skip_reason: skipReason,
    bytes: count(result.bytes),
    changed_tables: count(result.changed_tables),
    failure_code: success ? null : safeBackupFailureCode(result.failure_code) || 'BACKUP_SCHEDULED_JOB_FAILED',
    failure_stage: success ? null : safeBackupFailureStage(result.failure_stage) || 'worker_execution',
    failure_reason: success ? null : safeBackupFailureReason(result.failure_reason),
    failure_detail: success ? null : safeBackupFailureDetail(result.failure_detail),
  };
}

async function processBackupTask(
  env: any,
  actor: RestoreCoordinatorActor,
  task: BackupTask,
): Promise<void> {
  const startedAt = task.job.started_at || new Date().toISOString();
  let result: { success: boolean; [key: string]: unknown };
  try {
    await renew(actor, task, 'backup');
    result = await executeCronBackup(env, { force: task.job.force, skipBackup: task.job.skip_backup });
  } catch {
    result = { success: false, failure_code: 'BACKUP_SCHEDULED_JOB_FAILED', failure_stage: 'worker_execution' };
  }
  const finishedAt = new Date().toISOString();
  const success = result.success === true;
  const sanitized = safeBackupResult(result, success);
  const failureCode = success ? undefined : safeBackupFailureCode(sanitized.failure_code) || 'BACKUP_SCHEDULED_JOB_FAILED';
  const failureStage = success ? undefined : safeBackupFailureStage(sanitized.failure_stage) || 'worker_execution';
  const finished = await boundedCoordinatorCall(actor.finishBackup({
    id: task.id,
    lease_token: task.lease_token,
    status: success ? 'ok' : 'failed',
    result: sanitized,
    failure_code: failureCode,
    failure_stage: failureStage,
    skip_reason: sanitized.skip_reason,
  }), COORDINATOR_TIMEOUT_MS).catch(() => ({ ok: false }));
  await recordBackupRunHistory(env.DB, {
    source: 'scheduled',
    startedAt,
    finishedAt,
    success,
    cooldown: Boolean(task.job.skip_backup),
    result: sanitized,
  });
  if (!success) await notifyScheduledBackupFailure(env);
  if (finished.ok !== true) console.error('backup_coordinator_finish_unavailable');
}

/** Consume one Rivet-coordinated restore or scheduled-backup job. */
export async function processRivetScheduledWork(
  env: any,
  factory?: RestoreCoordinatorClientFactory,
): Promise<{ idle: boolean; kind?: 'restore' | 'backup'; job_id?: string }> {
  const actor = createRestoreCoordinatorActor(env, factory);
  const claim = await boundedCoordinatorCall(actor.claimNext(), COORDINATOR_TIMEOUT_MS);
  if (!claim.claimed || !claim.kind || !claim.job || !claim.lease_token) return { idle: true };
  const id = String(claim.job.id || '');
  if (!id) throw new Error('RESTORE_CLAIM_INVALID');
  if (claim.kind === 'restore') {
    await processRestoreTask(env, actor, { job: claim.job as RestoreJobState, lease_token: claim.lease_token });
  } else {
    await processBackupTask(env, actor, { job: claim.job as CoordinatorBackupJob, id, lease_token: claim.lease_token });
  }
  return { idle: false, kind: claim.kind, job_id: id };
}

/** Narrow test helper for a queued job whose actor state is supplied by a fixture. */
export async function processClaimedRestoreJob(
  env: any,
  actor: RestoreCoordinatorActor,
  job: RestoreJobState,
  leaseToken: string,
): Promise<void> {
  await processRestoreTask(env, actor, { job, lease_token: leaseToken });
}

export type ScheduledBackupResult = CronBackupJob;
