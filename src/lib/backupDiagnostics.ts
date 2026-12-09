import { reportCrash } from './crashReporter';

// Only fixed codes are reported. Never forward backup names, job IDs, table
// contents, SQL, server error text, or uploaded file details to triage.
const RESTORE_FAILURES = new Set([
  'RESTORE_BATCH_FAILED', 'RESTORE_FOREIGN_KEY_CONSTRAINT',
  'RESTORE_COMMIT_UNCERTAIN', 'RESTORE_SAFETY_EXPORT_PENDING',
  'RESTORE_STAGE_FAILED', 'PRE_RESTORE_BACKUP_FAILED',
]);

export function reportBackupDiagnostic(kind: 'cron' | 'restore', code?: unknown): void {
  const safeCode = kind === 'cron' ? 'BACKUP_SCHEDULED_JOB_FAILED'
    : typeof code === 'string' && RESTORE_FAILURES.has(code) ? code : '';
  if (!safeCode) return;
  const error = new Error(`Database backup diagnostic: ${safeCode}`);
  // Avoid sending call stacks containing runtime details. The constant message
  // and route provide a stable deduplication fingerprint for the existing queue.
  error.stack = '';
  reportCrash(error, { route: '/settings', componentStack: 'Database backup or restore diagnostic. Review server-side job status and safety checks; do not retry destructive operations blindly.' });
}
