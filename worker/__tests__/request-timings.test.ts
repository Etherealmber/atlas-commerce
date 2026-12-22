import { describe, expect, it, vi } from 'vitest';
import { timedD1, withRequestTimings, measureRivetCall, type RequestTimings } from '../lib/requestTimings';
import { DemoD1 } from '../lib/demo/demoD1';

function fresh(): RequestTimings { return { dbQueryMs: 0, dbCalls: 0, rivetMs: 0, rivetCalls: 0 }; }

describe('request scoped binding timings', () => {
  it('times only executed D1 calls, preserves batch statements and counts failures', async () => {
    const statement = { bind: vi.fn(), first: vi.fn(async () => ({ id: 1 })), run: vi.fn(async () => { throw new Error('failed'); }) };
    statement.bind.mockReturnValue(statement);
    const batch = vi.fn(async () => []);
    const db = timedD1({ prepare: () => statement, batch } as unknown as D1Database);
    const record = fresh();
    await withRequestTimings(record, async () => {
      const prepared = db.prepare('select ?').bind(1);
      expect(record.dbCalls).toBe(0);
      expect(await prepared.first()).toEqual({ id: 1 });
      await db.batch([prepared]);
      await expect(prepared.run()).rejects.toThrow('failed');
    });
    expect(batch).toHaveBeenCalledWith([statement]);
    expect(record.dbCalls).toBe(3);
    expect(record.dbQueryMs).toBeGreaterThanOrEqual(0);
    expect(record.rivetCalls).toBe(0);
  });

  it('records actual demo Rivet transport and D1 calls separately, including overlapping time', async () => {
    const transport = vi.fn(() => measureRivetCall(async () => ({ ok: true, result: { columns: ['n'], rows: [[1]], meta: {} } })));
    const db = timedD1(new DemoD1(transport, 'test') as unknown as D1Database);
    const record = fresh();
    await withRequestTimings(record, async () => { await db.prepare('select 1').all(); });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(record.dbCalls).toBe(1);
    expect(record.rivetCalls).toBe(1);
  });

  it('isolates concurrent requests and counts failed Rivet RPCs', async () => {
    const a = fresh(); const b = fresh();
    await Promise.all([
      withRequestTimings(a, () => measureRivetCall(async () => { await Promise.resolve(); })),
      withRequestTimings(b, () => measureRivetCall(async () => { throw new Error('unavailable'); }).catch(() => undefined)),
    ]);
    expect(a.rivetCalls).toBe(1); expect(b.rivetCalls).toBe(1);
    expect(a.dbCalls + b.dbCalls).toBe(0);
  });
});

it('preserves migration memoization when a root D1 binding is wrapped', async () => {
  const { registerDbRoot, schemaOnceForDb } = await import('../lib/schema');
  const statement = { run: async () => ({ success: true }) };
  const root = { prepare: () => statement } as unknown as D1Database;
  const first = timedD1(root); const second = timedD1(root);
  registerDbRoot(first, root); registerDbRoot(second, root);
  const record = fresh(); const initialize = vi.fn(async (db: D1Database) => { await db.prepare('CREATE TABLE example (id)').run(); });
  await withRequestTimings(record, async () => {
    await schemaOnceForDb(first, 'timing-test-initializer', () => initialize(first));
    await schemaOnceForDb(second, 'timing-test-initializer', () => initialize(second));
  });
  expect(initialize).toHaveBeenCalledOnce(); expect(record.dbCalls).toBe(1);
});

it('times the actual Rivet status RPC without contacting a remote service', async () => {
  const { getRivetJournalStatus } = await import('../lib/journalRivet');
  const status = vi.fn(async () => ({ pending_count: 0 }));
  const record = fresh();
  await withRequestTimings(record, async () => {
    await getRivetJournalStatus({ RIVET_TOKEN: 'local-test-only' } as any, undefined,
      () => ({ journalBuffer: { getOrCreate: () => ({ status } as any) } }));
  });
  expect(status).toHaveBeenCalledOnce(); expect(record.rivetCalls).toBe(1);
});

it('does not replace the shared D1 binding across simultaneous timed requests', async () => {
  const { default: worker } = await import('../index');
  const statement = {
    bind() { return this; },
    async first() { return null; },
    async all() { return { success: true, results: [] }; },
    async run() { return { success: true, results: [], meta: {} }; },
  };
  const sessions: object[] = [];
  const root: any = {
    prepare: () => statement,
    withSession: () => { const session = { prepare: () => statement, getBookmark: () => null }; sessions.push(session); return session; },
  };
  const env: any = { DB: root };
  const ctx: any = { waitUntil() {}, passThroughOnException() {} };
  const responses = await Promise.all([
    worker.fetch(new Request('https://local.test/api/inventory/locations'), env, ctx),
    worker.fetch(new Request('https://local.test/api/inventory/locations'), env, ctx),
  ]);
  for (const response of responses) {
    expect(response.headers.get('Server-Timing')).toContain('autoMigration;desc="bypassed"');
    expect(response.headers.get('Server-Timing')).not.toContain('rivetMs');
  }
  expect(sessions).toHaveLength(2);
  expect(env.DB).toBe(root);
});
