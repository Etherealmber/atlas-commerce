/** Keep independent scheduled workloads on exact, auditable cron expressions. */
export const AGENT_CLEANUP_CRON = '*/15 * * * *';
export const DAILY_BUSINESS_CRON = '35 7 * * *';
export const DATABASE_BACKUP_CRON = '0 */12 * * *';

export function classifyScheduledJob(cron: unknown): 'agent-cleanup' | 'daily-business' | 'database-backup' | 'unknown' {
  if (cron === AGENT_CLEANUP_CRON) return 'agent-cleanup';
  if (cron === DAILY_BUSINESS_CRON) return 'daily-business';
  if (cron === DATABASE_BACKUP_CRON) return 'database-backup';
  return 'unknown';
}
