// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'device' }));
vi.mock('../lib/crashReporter', () => ({ reportCrash: vi.fn() }));
vi.mock('../components/AppDialogs', () => ({ uiToast: vi.fn() }));
import { api } from '../api';
import { uiToast } from '../components/AppDialogs';
import { setToken, clearToken } from '../auth';
import { schemaOnceForDb, SchemaBusyError, SCHEMA_WAITER_LIMIT_MS } from '../../worker/lib/schema';

afterEach(() => { clearToken(); vi.unstubAllGlobals(); vi.useRealTimers(); });
it('waits for a slow worker migration, informs the user and retries safely', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
  setToken('token', undefined, 'alice', 'admin');
  const db = { prepare: () => ({}) } as unknown as D1Database;
  let release!: () => void;
  const original = schemaOnceForDb(db, 'auto_sql_migrations_0013_0020', () => new Promise<void>(resolve => { release = resolve; }));
  const competing = vi.fn(async () => {});
  const fetcher = vi.fn(async () => {
    try {
      await schemaOnceForDb(db, 'auto_sql_migrations_0013_0020', competing);
      return new Response(JSON.stringify({ success: true, data: [] }));
    } catch (e) {
      if (!(e instanceof SchemaBusyError)) throw e;
      return new Response(JSON.stringify({ success: false, code: 'SERVICE_UNAVAILABLE', details: { reason: 'SCHEMA_INITIALIZING', waiterLimitMs: SCHEMA_WAITER_LIMIT_MS } }), { status: 503, headers: { 'Retry-After': '3' } });
    }
  });
  vi.stubGlobal('fetch', fetcher);
  const request = api.getProducts({ q: 'slow-recovery' });
  await vi.advanceTimersByTimeAsync(10_100);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(uiToast).toHaveBeenCalledWith(expect.stringContaining('Initialisation en cours'), 'info');
  release(); await original;
  await vi.advanceTimersByTimeAsync(3_000);
  await expect(request).resolves.toMatchObject({ success: true });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(competing).not.toHaveBeenCalled();
});
