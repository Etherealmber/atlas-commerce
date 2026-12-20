import { describe, expect, it, vi } from 'vitest';
import { schemaOnce, schemaOnceForDb, setAutoMigrationPhase } from '../lib/schema';

const db = () => ({ prepare: () => ({}) } as unknown as D1Database);
describe('request-owned initialization', () => {
  it('does not await a stuck request and caches only successful work', async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const first = schemaOnce('cross-request-test', () => blocked);
    const run = vi.fn(async () => {});
    await schemaOnce('cross-request-test', run);
    expect(run).toHaveBeenCalledOnce();
    await schemaOnce('cross-request-test', run);
    expect(run).toHaveBeenCalledOnce();
    release(); await first;
  });
  it('retries failed initialization and separates DB bindings', async () => {
    const a = db(); const b = db(); const run = vi.fn(async () => {});
    await expect(schemaOnceForDb(a, 'test', async () => { throw new Error('failed'); })).rejects.toThrow('failed');
    await schemaOnceForDb(a, 'test', run); await schemaOnceForDb(a, 'test', run); await schemaOnceForDb(b, 'test', run);
    expect(run).toHaveBeenCalledTimes(2);
  });
  it('fails closed after bounded waiting if a migration never completes', async () => {
    vi.useFakeTimers();
    try {
      const database = db(); let release!: () => void;
      const first = schemaOnceForDb(database, 'offline_ops_schema_v20', () => new Promise<void>(resolve => { release = resolve; }));
      const second = schemaOnceForDb(database, 'offline_ops_schema_v20', async () => {});
      const rejected = expect(second).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', status: 503 });
      await vi.advanceTimersByTimeAsync(10100);
      await rejected; release(); await first;
    } finally { vi.useRealTimers(); }
  });
  it('does not overlap potentially destructive legacy migrations', async () => {
    const database = db(); let release!: () => void;
    const first = schemaOnceForDb(database, 'offline_ops_schema_v20', () => new Promise<void>(resolve => { release = resolve; }));
    const run = vi.fn(async () => {});
    const second = schemaOnceForDb(database, 'offline_ops_schema_v20', run);
    expect(run).not.toHaveBeenCalled(); release(); await Promise.all([first, second]);
    expect(run).not.toHaveBeenCalled();
  });
});

it('omits undefined R2 options in the demo bucket while preserving pagination', async () => {
  const { prefixedBucket } = await import('../lib/demo/demoEnv');
  const list = vi.fn(async (options: any) => {
    expect(Object.hasOwn(options, 'startAfter')).toBe(false);
    if (options.cursor === undefined) expect(Object.hasOwn(options, 'cursor')).toBe(false);
    return { objects: [], truncated: false, delimitedPrefixes: [] };
  });
  const wrapped = prefixedBucket({ list } as any, 'demo/');
  await wrapped.list({ prefix: 'agent/', cursor: undefined } as any);
  await wrapped.list({ prefix: 'agent/', cursor: 'next' });
  expect(list.mock.calls[0][0].prefix).toBe('demo/agent/');
  expect(list.mock.calls[1][0].cursor).toBe('next');
});

it('reports the active phase and bounded age without clearing or overlapping a stuck initializer', async () => {
  vi.useFakeTimers();
  try {
    const database = db(); let release!: () => void;
    const first = schemaOnceForDb(database, 'auto_sql_migrations_0013_0020', () => new Promise<void>(resolve => { release = resolve; }));
    setAutoMigrationPhase(database, 'payroll');
    await vi.advanceTimersByTimeAsync(60_000);
    const other = vi.fn(async () => {});
    const second = schemaOnceForDb(database, 'auto_sql_migrations_0013_0020', other);
    const rejected = expect(second).rejects.toMatchObject({ migration: 'auto_sql_migrations_0013_0020', phase: 'payroll', age: '1m_to_5m' });
    await vi.advanceTimersByTimeAsync(10100); await rejected;
    expect(other).not.toHaveBeenCalled(); release(); await first;
  } finally { vi.useRealTimers(); }
});

 it('allows a slow migration to finish without starting a competing initializer', async () => {
  vi.useFakeTimers();
  try {
    const database = db(); let release!: () => void;
    const first = schemaOnceForDb(database, 'auto_sql_migrations_0013_0020', () => new Promise<void>(resolve => { release = resolve; }));
    const other = vi.fn(async () => {});
    const second = schemaOnceForDb(database, 'auto_sql_migrations_0013_0020', other);
    await vi.advanceTimersByTimeAsync(4500);
    expect(other).not.toHaveBeenCalled();
    release(); await first; await vi.advanceTimersByTimeAsync(20); await second;
    expect(other).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('bounds background migration waiters without overlapping the owner and recovers after completion', async () => {
  vi.useFakeTimers();
  try {
    const { runAutoSqlMigrationsForRequest } = await import('../lib/autoMigrations');
    const database = db();
    let release!: () => void;
    const owner = schemaOnceForDb(database, 'auto_sql_migrations_0013_0020', () => new Promise<void>(resolve => { release = resolve; }));
    const work = runAutoSqlMigrationsForRequest(database, undefined, 200);
    const rejected = expect(work).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', waiterLimitMs: 200 });
    await vi.advanceTimersByTimeAsync(200);
    await rejected;
    release(); await owner;
    await expect(runAutoSqlMigrationsForRequest(database, undefined, 200)).resolves.toBeUndefined();
  } finally { vi.useRealTimers(); }
});
