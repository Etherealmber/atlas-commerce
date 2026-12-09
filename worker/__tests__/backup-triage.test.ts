import { expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ ensure: vi.fn(async () => {}), report: vi.fn(async (..._args: unknown[]) => ({})) }));
vi.mock('../lib/reports', () => ({ ensureReportTables: calls.ensure, reportCrash: calls.report }));
vi.mock('../routes/backups', () => ({ executeCronBackup: vi.fn(async () => ({ success: false, error: 'secret internal detail' })) }));

it('sends a fixed deduplicable cron failure signal without exposing job data', async () => {
  const { RestoreHub } = await import('../durable/RestoreHub');
  const store = new Map<string, any>([['cron_job', { id: 'sensitive-job', status: 'queued', queued_at: '2026-01-01T00:00:00Z' }]]);
  const state = { storage: { get: async (k: string) => store.get(k), put: async (k: string, value: any) => { store.set(k, value); } }, blockConcurrencyWhile: async (f: () => Promise<unknown>) => f() };
  const records: unknown[][] = [];
  const db = { prepare: (sql: string) => { let args: unknown[] = []; const stmt = { bind: (...v: unknown[]) => { args = v; return stmt; }, run: async () => { if (sql.startsWith('INSERT INTO backup_run_history')) records.push(args); return { success: true }; } }; return stmt; } };
  const hub = new RestoreHub(state as any, { DB: db } as any);
  await hub.alarm();
  expect(store.get('cron_job').status).toBe('failed');
  expect(records).toHaveLength(1);
  expect(records[0][3]).toBe('failed');
  expect(JSON.stringify(records)).not.toMatch(/secret|sensitive-job/);
  expect(calls.ensure).toHaveBeenCalledOnce();
  expect(calls.report).toHaveBeenCalledOnce();
  const body = calls.report.mock.calls[0][2] as any;
  expect(body.message).toBe('Database backup diagnostic: BACKUP_SCHEDULED_JOB_FAILED');
  expect(JSON.stringify(body)).not.toMatch(/secret|sensitive-job/);
});
