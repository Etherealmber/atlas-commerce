// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { setToken, clearToken } from '../auth';
import { invalidateGetCache } from '../lib/perf';
vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'device' }));
beforeEach(() => { localStorage.clear(); invalidateGetCache(); setToken('alice-token', undefined, 'alice', 'user'); });
afterEach(() => { clearToken(); invalidateGetCache(); vi.unstubAllGlobals(); });
it('deduplicates profile reads and invalidates after a profile update', async () => {
  let version = 0;
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method === 'PATCH') version++;
    return Response.json({ data: { username: 'alice', display_name: `Name ${version}` } });
  });
  vi.stubGlobal('fetch', fetcher);
  const [a,b] = await Promise.all([api.getMe(), api.getMe()]);
  expect(a.data.display_name).toBe('Name 0'); expect(b.data.display_name).toBe('Name 0');
  expect(fetcher).toHaveBeenCalledTimes(1);
  await api.updateMe({display_name:'Name 1'});
  expect((await api.getMe()).data.display_name).toBe('Name 1');
  expect(fetcher).toHaveBeenCalledTimes(3);
});
