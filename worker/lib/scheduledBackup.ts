import { enqueueCronBackup, type CronBackupJob } from '../routes/backups';
import { notifyScheduledBackupFailure } from './backupFailureNotification';
import { boundedCoordinatorCall, createRestoreCoordinatorActor, type RestoreCoordinatorActor } from './restoreCoordinator';

const DEFAULT_TIMEOUT_MS = 14 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;

type SupervisorOptions = {
  timeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  createCoordinator?: (env: any) => RestoreCoordinatorActor;
};

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Optional bounded supervisor for callers that explicitly wait for a Rivet-
 * coordinated scheduled backup. Production cron requests enqueue and return
 * 202; the Worker minute trigger consumes the durable Actor job separately.
 */
async function runScheduledBackupInner(env: any, options: SupervisorOptions): Promise<CronBackupJob> {
  const now = options.now || Date.now;
  const pause = options.sleep || sleep;
  const deadline = now() + Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const pollMs = Math.max(1, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  let coordinator: RestoreCoordinatorActor;
  try { coordinator = options.createCoordinator?.(env) || createRestoreCoordinatorActor(env); }
  catch { throw new Error('BACKUP_QUEUE_UNAVAILABLE'); }

  const { job } = await enqueueCronBackup(env, coordinator, false);

  while (true) {
    if (now() >= deadline) throw new Error('BACKUP_SCHEDULED_JOB_TIMEOUT');
    let status: Awaited<ReturnType<RestoreCoordinatorActor['status']>>;
    try {
      status = await boundedCoordinatorCall(coordinator.status({ backup_id: job.id }), 5_000);
    } catch { throw new Error('BACKUP_STATUS_UNAVAILABLE'); }
    if (now() >= deadline) throw new Error('BACKUP_SCHEDULED_JOB_TIMEOUT');
    const current = status.backup;
    if (!current || current.id !== job.id) throw new Error('BACKUP_STATUS_UNAVAILABLE');
    if (current.status === 'ok') return current as CronBackupJob;
    if (current.status === 'failed') throw new Error('BACKUP_SCHEDULED_JOB_FAILED');
    if (current.status !== 'queued' && current.status !== 'running') throw new Error('BACKUP_STATUS_UNAVAILABLE');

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
