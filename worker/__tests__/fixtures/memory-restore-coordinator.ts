import type { CoordinatorBackupJob, RestoreCoordinatorActor, RestoreJobState } from '../../lib/restoreCoordinator';

export function createMemoryRestoreCoordinator() {
  let restore: RestoreJobState | null = null;
  let backup: CoordinatorBackupJob | null = null;
  let lease: { kind: 'restore' | 'backup'; id: string; token: string } | null = null;
  let sequence = 0;
  const active = (job: RestoreJobState | null) => !!job && (job.status === 'running' || job.status === 'pending');
  const actor: RestoreCoordinatorActor = {
    health: async () => ({ ok: true, schema: 1 }),
    status: async (request) => ({
      restore: restore && (!request?.restore_id || request.restore_id === restore.id) ? structuredClone(restore) : null,
      backup: backup && (!request?.backup_id || request.backup_id === backup.id) ? structuredClone(backup) : null,
    }),
    reserveRestore: async (job) => {
      if (active(restore)) {
        if (restore?.id === job.id && restore.reservation_required && !restore.start) return { ok: true, data: structuredClone(restore), already_reserved: true };
        return { ok: false, code: 'RESTORE_BUSY_OR_FINISHED' };
      }
      restore = { ...structuredClone(job), reservation_required: true, reservation_expires_at: Date.now() + 20 * 60_000, start: false, commit_started: false, cancel: false };
      return { ok: true, data: structuredClone(restore) };
    },
    updateRestore: async ({ id, patch }) => {
      if (!restore || restore.id !== id || restore.status === 'ok' || restore.status === 'failed' || restore.cancel) return { ok: false, code: 'RESTORE_JOB_FINISHED' };
      restore = { ...restore, ...structuredClone(patch), id };
      return { ok: true, data: structuredClone(restore) };
    },
    startRestore: async ({ id, patch = {} }) => {
      if (!restore || restore.id !== id || !restore.reservation_required || !active(restore) || restore.commit_started || restore.cancel) return { ok: false, code: 'RESTORE_RESERVATION_EXPIRED' };
      restore = { ...restore, ...structuredClone(patch), id, status: 'running', start: true, reservation_expires_at: null };
      return { ok: true, data: structuredClone(restore), already_started: true };
    },
    cancelRestore: async ({ id, message }) => {
      if (!restore || restore.id !== id || !active(restore) || restore.commit_started || restore.error === 'RESTORE_COMMIT_UNCERTAIN') return { ok: false, code: 'RESTORE_NOT_CANCELLABLE' };
      restore = { ...restore, status: 'failed', message: message || 'Restauration annulée', error: 'CANCELLED', progress: 100, finished_at: new Date().toISOString(), cancel: true };
      if (lease?.kind === 'restore' && lease.id === id) lease = null;
      return { ok: true, data: structuredClone(restore) };
    },
    claimNext: async () => {
      if (lease) return { claimed: false, reason: 'busy' };
      if (backup && ['queued', 'running'].includes(backup.status)) {
        backup = { ...backup, status: 'running', started_at: backup.started_at || new Date().toISOString(), attempt_started_at: new Date().toISOString(), attempts: (backup.attempts || 0) + 1 };
        const token = `lease-${++sequence}`;
        lease = { kind: 'backup', id: backup.id, token };
        return { claimed: true, kind: 'backup', job: structuredClone(backup), lease_token: token };
      }
      if (restore?.start && active(restore)) {
        restore = { ...restore, attempts: (restore.attempts || 0) + 1 };
        const token = `lease-${++sequence}`;
        lease = { kind: 'restore', id: restore.id, token };
        return { claimed: true, kind: 'restore', job: structuredClone(restore), lease_token: token };
      }
      return { claimed: false, reason: 'empty' };
    },
    renewLease: async ({ kind, id, lease_token }) => ({ ok: lease?.kind === kind && lease.id === id && lease.token === lease_token }),
    updateRestoreFromWorker: async ({ id, lease_token, patch }) => {
      if (!restore || restore.id !== id || lease?.kind !== 'restore' || lease.id !== id || lease.token !== lease_token) return { ok: false, code: 'RESTORE_LEASE_LOST' };
      restore = { ...restore, ...structuredClone(patch), id };
      return { ok: true, data: structuredClone(restore) };
    },
    retryRestore: async ({ id, lease_token, patch = {} }) => {
      if (!restore || restore.id !== id || lease?.kind !== 'restore' || lease.token !== lease_token) return { ok: false, code: 'RESTORE_LEASE_LOST' };
      restore = { ...restore, ...structuredClone(patch), status: 'running', next_attempt_at: Date.now() + 5_000 };
      lease = null;
      return { ok: true, data: structuredClone(restore) };
    },
    finishRestore: async ({ id, lease_token, patch }) => {
      if (!restore || restore.id !== id || lease?.kind !== 'restore' || lease.token !== lease_token) return { ok: false, code: 'RESTORE_LEASE_LOST' };
      restore = { ...restore, ...structuredClone(patch), id, finished_at: patch.finished_at || new Date().toISOString(), progress: 100 };
      lease = null;
      return { ok: true, data: structuredClone(restore) };
    },
    enqueueBackup: async ({ force = false, skip_backup = false } = {}) => {
      if (backup && ['queued', 'running'].includes(backup.status)) return { ok: true, already_running: true, data: structuredClone(backup) };
      backup = { id: `cron-test-${++sequence}`, status: 'queued', force, skip_backup, queued_at: new Date().toISOString(), attempts: 0 };
      return { ok: true, already_running: false, data: structuredClone(backup) };
    },
    finishBackup: async ({ id, lease_token, status, result, failure_code, failure_stage, skip_reason }) => {
      if (!backup || backup.id !== id || lease?.kind !== 'backup' || lease.token !== lease_token) return { ok: false, code: 'BACKUP_LEASE_LOST' };
      backup = { ...backup, status, finished_at: new Date().toISOString(), result, failure_code, failure_stage, skip_reason };
      lease = null;
      return { ok: true, data: structuredClone(backup) };
    },
  };
  return {
    actor,
    getRestore: () => restore && structuredClone(restore),
    setRestore: (value: RestoreJobState | null) => { restore = value && structuredClone(value); },
    claimRestore: (value: RestoreJobState, token = 'test-restore-lease') => {
      restore = structuredClone(value);
      lease = { kind: 'restore', id: value.id, token };
      return { job: structuredClone(restore), lease_token: token };
    },
    getBackup: () => backup && structuredClone(backup),
    setBackup: (value: CoordinatorBackupJob | null) => { backup = value && structuredClone(value); },
    getLease: () => lease && structuredClone(lease),
  };
}
