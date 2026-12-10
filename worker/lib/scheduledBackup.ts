import { CRON_BACKUP_HUB_NAME, enqueueCronBackup, type CronBackupJob } from '../routes/backups';
import { notifyScheduledBackupFailure } from './backupFailureNotification';

const DEFAULT_TIMEOUT_MS = 14 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;

type SupervisorOptions = {
  timeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Optional bounded supervisor for callers that must await a Durable Object
 * backup. Production scheduling is external (cron-job.org); a successful
 * enqueue/HTTP 202 is never proof that backup work completed.
 */
async function runScheduledBackupInner(env: any, options: SupervisorOptions): Promise<CronBackupJob> {
  const now = options.now || Date.now;
  const pause = options.sleep || sleep;
  const deadline = now() + Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const pollMs = Math.max(1, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  const namespace = env?.RESTORE_HUB as DurableObjectNamespace | undefined;
  if (!namespace || typeof namespace.idFromName !== 'function') throw new Error('BACKUP_QUEUE_UNAVAILABLE');
  let hub: DurableObjectStub;
  try { hub = namespace.get(namespace.idFromName(CRON_BACKUP_HUB_NAME)); }
  catch { throw new Error('BACKUP_QUEUE_UNAVAILABLE'); }

  const { job } = await enqueueCronBackup(env, hub, false);

  while (true) {
    if (now() >= deadline) throw new Error('BACKUP_SCHEDULED_JOB_TIMEOUT');
    let response: Response;
    try { response = await hub.fetch('https://cron-backup/cron-backup/status'); }
    catch { throw new Error('BACKUP_STATUS_UNAVAILABLE'); }
    if (!response.ok) throw new Error('BACKUP_STATUS_UNAVAILABLE');
    const result = await response.json().catch(() => null) as { success?: boolean; data?: CronBackupJob | null } | null;
    if (now() >= deadline) throw new Error('BACKUP_SCHEDULED_JOB_TIMEOUT');
    if (result?.success !== true || !result.data || result.data.id !== job.id) throw new Error('BACKUP_STATUS_UNAVAILABLE');

    if (result.data.status === 'ok') return result.data;
    if (result.data.status === 'failed') throw new Error('BACKUP_SCHEDULED_JOB_FAILED');
    if (result.data.status !== 'queued' && result.data.status !== 'running') throw new Error('BACKUP_STATUS_UNAVAILABLE');

    const remaining = deadline - now();
    if (remaining <= 0) throw new Error('BACKUP_SCHEDULED_JOB_TIMEOUT');
    await pause(Math.min(pollMs, remaining));
  }
}

export async function runScheduledBackup(env: any, options: SupervisorOptions = {}): Promise<CronBackupJob> {
  try { return await runScheduledBackupInner(env, options); }
  catch (error) {
    await notifyScheduledBackupFailure(env);
    throw error;
  }
}
