import { expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ ensure: vi.fn(async () => {}), report: vi.fn(async (..._args: unknown[]) => ({})) }));
vi.mock('../lib/reports', () => ({ ensureReportTables: calls.ensure, reportCrash: calls.report }));
vi.mock('../routes/backups', () => ({ executeCronBackup: vi.fn(async () => ({ success: false, error: 'secret internal detail' })) }));

it('sends a fixed deduplicable scheduled-backup failure signal without exposing job data', async () => {
  const { processRivetScheduledWork } = await import('../lib/restoreJobProcessor');
  const { createMemoryRestoreCoordinator } = await import('./fixtures/memory-restore-coordinator');
  const coordinator = createMemoryRestoreCoordinator();
  const queued = await coordinator.actor.enqueueBackup({ force: false, skip_backup: false });
  const records: unknown[][] = [];
  const db = {
    prepare: (sql: string) => {
      let args: unknown[] = [];
      const stmt = {
        bind: (...values: unknown[]) => { args = values; return stmt; },
        run: async () => {
          if (sql.startsWith('INSERT INTO backup_run_history')) records.push(args);
          return { success: true };
        },
      };
      return stmt;
    },
  };
  const env: any = {
    RIVET_ENDPOINT: 'https://haytamhgghts02-api.onrivet.dev', RIVET_TOKEN: 'local-test-token',
    DB: db, IMAGES: { head: async () => null },
  };
  const factory = () => ({ restoreCoordinator: { getOrCreate: () => coordinator.actor } }) as any;

  await processRivetScheduledWork(env, factory);
  expect(coordinator.getBackup()).toMatchObject({ id: queued.data?.id, status: 'failed', failure_code: 'BACKUP_SCHEDULED_JOB_FAILED' });
  expect(records).toHaveLength(1);
  expect(records[0][3]).toBe('failed');
  expect(JSON.stringify(records)).not.toMatch(/secret|sensitive-job/);
  expect(calls.ensure).toHaveBeenCalledOnce();
  expect(calls.report).toHaveBeenCalledOnce();
  const body = calls.report.mock.calls[0][2] as any;
  expect(body.message).toBe('Database backup diagnostic: BACKUP_SCHEDULED_JOB_FAILED');
  expect(JSON.stringify(body)).not.toMatch(/secret|sensitive-job/);
});

it('bounds a delayed scheduled-backup notification attempt', async () => {
  let signalStarted!: () => void;
  const started = new Promise<void>(resolve => { signalStarted = resolve; });
  let settleReport!: () => void;
  let reportSettled = false;
  calls.ensure.mockReset().mockResolvedValue(undefined);
  calls.report.mockReset().mockImplementation(() => new Promise<{}>(resolve => {
    settleReport = () => { reportSettled = true; resolve({}); };
    signalStarted();
  }));
  const { notifyScheduledBackupFailure } = await import('../lib/backupFailureNotification');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers();
  try {
    const notification = notifyScheduledBackupFailure({ DB: {} });
    await started;
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(notification).resolves.toBeUndefined();
    expect(calls.report).toHaveBeenCalledOnce();
    expect(reportSettled).toBe(false);
    settleReport();
    await Promise.resolve();
    expect(reportSettled).toBe(true);
    expect(log).toHaveBeenCalledWith('backup_failure_notification_unavailable');
  } finally {
    vi.useRealTimers();
    log.mockRestore();
  }
});
