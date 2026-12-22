import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

const reports = vi.hoisted(() => ({
  ensure: vi.fn(async () => {}),
  report: vi.fn(async (..._args: unknown[]) => ({ id: 1, deduped: false, issue_url: '' })),
}));
vi.mock('../lib/reports', () => ({ ensureReportTables: reports.ensure, reportCrash: reports.report }));

beforeEach(() => vi.clearAllMocks());

describe('Rivet-coordinated scheduled backup failures', () => {
  it('fails closed when ordinary cron enqueue has no configured coordinator', async () => {
    const { registerBackupRoutes } = await import('../routes/backups');
    const app = new Hono<{ Bindings: any }>();
    registerBackupRoutes(app, {
      requireOwner: () => ({ ok: true, username: 'owner' }),
      hmacSha256Hex: async () => 'hmac', writeAudit: async () => {},
      purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }),
    });
    const response = await app.request('/api/cron/backup-execute', {
      method: 'POST', headers: { Authorization: 'Bearer cron-secret' },
    }, { CRON_SECRET: 'cron-secret' });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ success: false, code: 'BACKUP_QUEUE_UNAVAILABLE' });
    expect(reports.ensure).not.toHaveBeenCalled();
    expect(reports.report).not.toHaveBeenCalled();
  });

  it('returns a controlled queue error and reports a fixed signal without exposing provider details', async () => {
    const { registerBackupRoutes } = await import('../routes/backups');
    const app = new Hono<{ Bindings: any }>();
    const quotaError = 'private Rivet storage quota and credential details';
    registerBackupRoutes(app, {
      requireOwner: () => ({ ok: true, username: 'owner' }),
      hmacSha256Hex: async () => 'hmac',
      writeAudit: async () => {},
      purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }),
      createRestoreCoordinator: () => ({ enqueueBackup: async () => { throw new Error(quotaError); } }) as any,
    });
    const env: any = {
      CRON_SECRET: 'cron-secret', DB: {}, IMAGES: { head: async () => null },
    };
    const response = await app.request('/api/cron/backup-execute', {
      method: 'POST', headers: { Authorization: 'Bearer cron-secret' },
    }, env);

    expect(response.status).toBe(503);
    const body = await response.json() as any;
    expect(body).toMatchObject({ success: false, code: 'BACKUP_QUEUE_UNAVAILABLE' });
    expect(JSON.stringify(body)).not.toContain(quotaError);
    expect(reports.ensure).toHaveBeenCalledOnce();
    expect(reports.report).toHaveBeenCalledOnce();
    const report = reports.report.mock.calls[0][2] as any;
    expect(report).toMatchObject({ message: 'Database backup diagnostic: BACKUP_SCHEDULED_JOB_FAILED', stack: '' });
    expect(JSON.stringify(report)).not.toContain(quotaError);
  });

  it('returns only allowlisted database read context from a failed scheduled-job status', async () => {
    const { registerBackupRoutes } = await import('../routes/backups');
    const app = new Hono<{ Bindings: any }>();
    const job: any = {
      id: 'backup-safe-detail', status: 'failed', queued_at: '2026-12-11T00:00:00.000Z',
      started_at: '2026-12-11T00:00:01.000Z', finished_at: '2026-12-11T00:00:02.000Z', attempts: 1,
      failure_code: 'BACKUP_DATABASE_SNAPSHOT_FAILED', failure_stage: 'database_snapshot',
      result: { success: false, failure_reason: 'database_read_failed', failure_detail: {
        operation: 'table_read', table: 'ip_reputation', database_error_code: 'SQLITE_ERROR',
      } },
    };
    registerBackupRoutes(app, {
      requireOwner: () => ({ ok: true, username: 'owner' }),
      hmacSha256Hex: async () => 'hmac', writeAudit: async () => {},
      purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }),
      createRestoreCoordinator: () => ({ status: async () => ({ restore: null, backup: job }) }) as any,
    });
    const env: any = { DB: {}, IMAGES: { head: async () => null } };
    const readStatus = async () => app.request('/api/admin/backup-status', {}, env);

    let response = await readStatus();
    expect(response.status).toBe(200);
    let body = await response.json() as any;
    expect(body.data.cron_job.failure_detail).toEqual({
      operation: 'table_read', table: 'ip_reputation', database_error_code: 'SQLITE_ERROR',
    });
    job.result.failure_detail = { operation: 'table_read', table: 'ip_reputation; private token', database_error_code: 'SQLITE_ERROR' };
    response = await readStatus();
    body = await response.json() as any;
    expect(body.data.cron_job.failure_detail).toBeNull();
    expect(JSON.stringify(body)).not.toContain('private token');
  });

  it('notifies when the bounded supervisor cannot enqueue because the coordinator rejects the request', async () => {
    const { runScheduledBackup } = await import('../lib/scheduledBackup');
    const quotaError = 'private Rivet storage quota and credential details';
    const actor = { enqueueBackup: async () => { throw new Error(quotaError); } };
    const env: any = { DB: {}, IMAGES: { head: async () => null } };

    await expect(runScheduledBackup(env, { createCoordinator: () => actor as any })).rejects.toThrow('BACKUP_QUEUE_UNAVAILABLE');
    expect(reports.ensure).toHaveBeenCalledOnce();
    expect(reports.report).toHaveBeenCalledOnce();
    expect(JSON.stringify(reports.report.mock.calls)).not.toContain(quotaError);
  });

  it('persists a sanitized terminal job and notifies after Worker backup execution fails', async () => {
    const backups = await import('../routes/backups');
    vi.spyOn(backups, 'executeCronBackup').mockResolvedValue({
      success: false,
      error: 'private R2 path and credentials',
      failure_code: 'BACKUP_DATABASE_SNAPSHOT_FAILED',
      failure_stage: 'database_snapshot',
      failure_reason: 'database_read_failed',
      failure_detail: { operation: 'table_read', table: 'ip_reputation', database_error_code: 'SQLITE_ERROR' },
    });
    const { processRivetScheduledWork } = await import('../lib/restoreJobProcessor');
    const { createMemoryRestoreCoordinator } = await import('./fixtures/memory-restore-coordinator');
    const coordinator = createMemoryRestoreCoordinator();
    const queued = await coordinator.actor.enqueueBackup({ force: false, skip_backup: false });
    expect(queued.ok).toBe(true);
    const env: any = {
      RIVET_ENDPOINT: 'https://haytamhgghts02-api.onrivet.dev', RIVET_TOKEN: 'local-test-token',
      DB: {}, IMAGES: { head: async () => null },
    };
    const factory = () => ({ restoreCoordinator: { getOrCreate: () => coordinator.actor } }) as any;

    await expect(processRivetScheduledWork(env, factory)).resolves.toMatchObject({ idle: false, kind: 'backup', job_id: queued.data?.id });
    expect(coordinator.getBackup()).toMatchObject({
      id: queued.data?.id, status: 'failed', attempts: 1,
      failure_code: 'BACKUP_DATABASE_SNAPSHOT_FAILED', failure_stage: 'database_snapshot',
      result: {
        success: false,
        failure_code: 'BACKUP_DATABASE_SNAPSHOT_FAILED',
        failure_reason: 'database_read_failed',
        failure_detail: { operation: 'table_read', table: 'ip_reputation', database_error_code: 'SQLITE_ERROR' },
      },
    });
    expect(JSON.stringify(coordinator.getBackup())).not.toMatch(/private R2 path|credentials/);
    expect(reports.ensure).toHaveBeenCalledOnce();
    expect(reports.report).toHaveBeenCalledOnce();
    expect(JSON.stringify(reports.report.mock.calls)).not.toContain('private R2 path and credentials');
  });
});

it('does not log provider error text when cooldown retention fails', async () => {
  vi.restoreAllMocks();
  const { executeCronBackup } = await import('../routes/backups');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const result = await executeCronBackup({ IMAGES: { list: async () => { throw new Error('synthetic-private-provider-detail'); } } }, { skipBackup: true });
    expect(result).toMatchObject({ success: true, skipped: true, skip_reason: 'cooldown' });
    expect(error).toHaveBeenCalledWith('cron_purge_err');
    expect(JSON.stringify([...error.mock.calls, ...log.mock.calls])).not.toContain('synthetic-private-provider-detail');
  } finally { error.mockRestore(); log.mockRestore(); }
});
