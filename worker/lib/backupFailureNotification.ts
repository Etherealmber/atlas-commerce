/** Send a fixed, deduplicable operational signal without forwarding storage errors or backup data. */
const REPORT_TIMEOUT_MS = 10_000;

export async function notifyScheduledBackupFailure(env: any): Promise<void> {
  if (!env?.DB) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reporting = (async () => {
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
    })();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('notification timeout')), REPORT_TIMEOUT_MS);
    });
    await Promise.race([reporting, timeout]);
  } catch {
    // Notification is best effort, bounded, and must not replace the original job result.
    console.error('backup_failure_notification_unavailable');
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
