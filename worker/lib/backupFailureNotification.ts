/** Send a fixed, deduplicable operational signal without forwarding storage errors or backup data. */
export async function notifyScheduledBackupFailure(env: any): Promise<void> {
  if (!env?.DB) return;
  try {
    const { ensureReportTables, reportCrash } = await import('./reports');
    await ensureReportTables(env.DB);
    await reportCrash(env.DB, env, {
      message: 'Database backup diagnostic: BACKUP_SCHEDULED_JOB_FAILED',
      stack: '',
      componentStack: 'Scheduled database backup failed. Inspect the background job and storage state; do not include backup contents or credentials.',
      route: '/settings',
      platform: 'web',
      version: '',
      ua: '',
    }, 'backup-scheduler');
  } catch {
    // Notification is best effort and must not replace the original job result.
    console.error('backup_failure_notification_unavailable');
  }
}
