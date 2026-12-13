import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

const reports = vi.hoisted(() => ({
  ensure: vi.fn(async () => {}),
  report: vi.fn(async (..._args: unknown[]) => ({ id: 1, deduped: false, issue_url: '' })),
}));
vi.mock('../lib/reports', () => ({ ensureReportTables: reports.ensure, reportCrash: reports.report }));

beforeEach(() => vi.clearAllMocks());

describe('scheduled backup storage failures', () => {
  it('returns only a bounded diagnostic for the synchronous no-DO fallback', async () => {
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
    expect(response.status).toBe(500);
    const body = await response.json() as any;
    expect(body).toMatchObject({ success: false, code: 'BACKUP_DATABASE_UNAVAILABLE', failure_stage: 'configuration' });
    expect(JSON.stringify(body)).not.toMatch(/binding missing|private|password|token/);
  });

  it('returns a controlled queue error and notifies without exposing a Durable Object quota detail', async () => {
    const { registerBackupRoutes } = await import('../routes/backups');
    const { RestoreHub } = await import('../durable/RestoreHub');
    const app = new Hono<{ Bindings: any }>();
    registerBackupRoutes(app, {
      requireOwner: () => ({ ok: true, username: 'owner' }),
      hmacSha256Hex: async () => 'hmac',
      writeAudit: async () => {},
      purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }),
    });

    const quotaError = 'Exceeded allowed rows written in Durable Objects free tier.';
    const storage = {
      get: async () => undefined,
      put: async () => { throw new Error(quotaError); },
      setAlarm: async () => {},
      transaction: async (fn: (txn: any) => Promise<unknown>) => fn({
        get: async () => undefined,
        put: async () => { throw new Error(quotaError); },
        setAlarm: async () => {},
      }),
    };
    const env: any = {
      CRON_SECRET: 'cron-secret',
      DB: {},
      IMAGES: { head: async () => null },
      RESTORE_HUB: {
        idFromName: () => 'cron-backup',
        get: () => ({ fetch: (url: string, init?: RequestInit) => new RestoreHub({ storage } as any, env).fetch(new Request(url, init)) }),
      },
    };
    const response = await app.request('/api/cron/backup-execute', {
      method: 'POST',
      headers: { Authorization: 'Bearer cron-secret' },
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

  it('notifies when the backup supervisor cannot enqueue because the Durable Object rejects storage writes', async () => {
    const { runScheduledBackup } = await import('../lib/scheduledBackup');
    const quotaError = 'Exceeded allowed rows written in Durable Objects free tier.';
    const env: any = {
      DB: {},
      IMAGES: { head: async () => null },
      RESTORE_HUB: {
        idFromName: () => 'cron-backup',
        get: () => ({ fetch: async () => { throw new Error(quotaError); } }),
      },
    };

    await expect(runScheduledBackup(env)).rejects.toThrow('BACKUP_QUEUE_UNAVAILABLE');
    expect(reports.ensure).toHaveBeenCalledOnce();
    expect(reports.report).toHaveBeenCalledOnce();
    expect(JSON.stringify(reports.report.mock.calls)).not.toContain(quotaError);
  });

  it('finishes an alarm as a failed job and notifies even if quota blocks every status write', async () => {
    const { RestoreHub } = await import('../durable/RestoreHub');
    const queued = { id: 'cron-storage-test', status: 'queued', queued_at: new Date().toISOString(), attempts: 0 };
    const store = new Map<string, unknown>([['cron_job', queued]]);
    const quotaError = 'Exceeded allowed rows written in Durable Objects free tier.';
    const storage = {
      get: async (key: string) => store.get(key),
      put: async () => { throw new Error(quotaError); },
      setAlarm: async () => {},
      transaction: async (fn: (txn: any) => Promise<unknown>) => fn({
        get: async (key: string) => store.get(key),
        put: async () => { throw new Error(quotaError); },
        setAlarm: async () => {},
      }),
    };
    const hub = new RestoreHub({ storage } as any, { DB: {} } as any);

    await expect(hub.alarm()).rejects.toThrow('BACKUP_STORAGE_UNAVAILABLE');
    const response = await hub.fetch(new Request('https://cron-backup/cron-backup/status'));
    const status = await response.json() as any;
    expect(status.data).toMatchObject({ id: queued.id, status: 'failed', error: 'BACKUP_STORAGE_UNAVAILABLE' });
    expect(JSON.stringify(status)).not.toContain(quotaError);
    expect(reports.ensure).toHaveBeenCalledOnce();
    expect(reports.report).toHaveBeenCalledOnce();
  });
});
