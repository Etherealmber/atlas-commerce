/** Keep independent scheduled workloads on exact, auditable cron expressions. */
export const AGENT_CLEANUP_CRON = '*/15 * * * *';
export const DAILY_BUSINESS_CRON = '35 7 * * *';
export const RIVET_WORK_CRON = '* * * * *';
export function classifyScheduledJob(cron: unknown): 'agent-cleanup' | 'daily-business' | 'rivet-work' | 'unknown' {
  if (cron === RIVET_WORK_CRON) return 'rivet-work';
  if (cron === AGENT_CLEANUP_CRON) return 'agent-cleanup';
  if (cron === DAILY_BUSINESS_CRON) return 'daily-business';
  return 'unknown';
}
