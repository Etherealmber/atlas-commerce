/** Bounded, sanitized operational metadata, never backup rows, keys or exceptions. */
import { safeBackupFailureCode, safeBackupFailureStage, type BackupFailureCode, type BackupFailureStage, type BackupSkipReason } from '../../shared/backupDiagnostics';

export async function recordBackupRunHistory(db: D1Database | undefined, input: {
  source: 'scheduled' | 'synchronous'; startedAt: string; finishedAt: string;
  success: boolean; cooldown: boolean; result?: Record<string, unknown>;
}): Promise<boolean> {
  if (!db) return false;
  const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
  const outcome = !input.success ? 'failed' : input.cooldown ? 'cooldown' : input.result?.skipped === true ? 'unchanged' : 'created';
  const failureCode: BackupFailureCode | null = input.success
    ? null
    : safeBackupFailureCode(input.result?.failure_code) || 'BACKUP_SCHEDULED_JOB_FAILED';
  const failureStage: BackupFailureStage | null = input.success ? null : safeBackupFailureStage(input.result?.failure_stage);
  const skipReason: BackupSkipReason = input.cooldown ? 'cooldown'
    : input.success && input.result?.skipped === true ? 'unchanged' : null;
  try {
    const result = await db.prepare(`INSERT INTO backup_run_history(source, started_at, finished_at, outcome, changed_tables, bytes, failure_code, failure_stage, skip_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(input.source, input.startedAt, input.finishedAt, outcome, count(input.result?.changed_tables), count(input.result?.bytes), failureCode, failureStage, skipReason).run();
    if ((result as { success?: boolean }).success === false) throw new Error('history unavailable');
    // Retain at most 90 days; this table is operational state, not a backup.
    await db.prepare(`DELETE FROM backup_run_history WHERE julianday(finished_at) < julianday('now', '-90 days')`).run();
    return true;
  } catch {
    console.warn('backup_history_write_unavailable');
    return false;
  }
}
