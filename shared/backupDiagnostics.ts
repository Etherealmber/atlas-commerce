export const BACKUP_FAILURE_CODES = [
  'BACKUP_DATABASE_UNAVAILABLE',
  'BACKUP_R2_UNAVAILABLE',
  'BACKUP_ENCRYPTION_KEY_MISSING',
  'BACKUP_DATABASE_SCHEMA_FAILED',
  'BACKUP_DATABASE_SNAPSHOT_FAILED',
  'BACKUP_ENCRYPTION_FAILED',
  'BACKUP_R2_LIST_FAILED',
  'BACKUP_R2_SNAPSHOT_WRITE_FAILED',
  'BACKUP_R2_LATEST_WRITE_FAILED',
  'BACKUP_R2_INDEX_WRITE_FAILED',
  'BACKUP_PUBLICATION_GATE_BUSY_OR_UNCERTAIN',
  'BACKUP_PUBLICATION_GATE_UNCERTAIN',
  'BACKUP_PUBLICATION_GATE_UNAVAILABLE',
  'BACKUP_STORAGE_UNAVAILABLE',
  'BACKUP_QUEUE_UNAVAILABLE',
  'BACKUP_STATUS_UNAVAILABLE',
  'BACKUP_SCHEDULED_JOB_TIMEOUT',
  'BACKUP_WORKER_EXECUTION_FAILED',
  'BACKUP_SCHEDULED_JOB_FAILED',
] as const;

export type BackupFailureCode = typeof BACKUP_FAILURE_CODES[number];

export const BACKUP_FAILURE_STAGES = [
  'configuration',
  'database_schema',
  'database_snapshot',
  'encryption',
  'r2_read',
  'r2_snapshot_write',
  'r2_latest_write',
  'r2_index_write',
  'publication_gate',
  'queue',
  'status',
  'worker_execution',
  'unknown',
] as const;

export type BackupFailureStage = typeof BACKUP_FAILURE_STAGES[number];
export const BACKUP_FAILURE_REASONS = [
  'snapshot_incomplete',
  'snapshot_schema_changed',
  'snapshot_row_limit',
  'snapshot_size_limit',
  'snapshot_schema_unavailable',
  'tombstones_invalid',
  'tombstones_unavailable',
  'tombstones_changed',
  'receipt_snapshot_incomplete',
  'receipt_snapshot_tables_missing',
  'bank_match_snapshot_incomplete',
  'database_read_failed',
  'unknown',
] as const;
export type BackupFailureReason = typeof BACKUP_FAILURE_REASONS[number];
export type BackupSkipReason = 'cooldown' | 'unchanged' | null;

const FAILURE_CODE_SET: ReadonlySet<string> = new Set(BACKUP_FAILURE_CODES);
const FAILURE_STAGE_SET: ReadonlySet<string> = new Set(BACKUP_FAILURE_STAGES);
const FAILURE_REASON_SET: ReadonlySet<string> = new Set(BACKUP_FAILURE_REASONS);

export function safeBackupFailureCode(value: unknown): BackupFailureCode | null {
  const code = typeof value === 'string' ? value : '';
  return FAILURE_CODE_SET.has(code) ? code as BackupFailureCode : null;
}

export function safeBackupFailureStage(value: unknown): BackupFailureStage | null {
  const stage = typeof value === 'string' ? value : '';
  return FAILURE_STAGE_SET.has(stage) ? stage as BackupFailureStage : null;
}

/** Allowlisted snapshot cause only; never pass raw D1/Worker exception text to clients. */
export function safeBackupFailureReason(value: unknown): BackupFailureReason | null {
  const reason = typeof value === 'string' ? value : '';
  return FAILURE_REASON_SET.has(reason) ? reason as BackupFailureReason : null;
}
