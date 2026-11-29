// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { invalidateGetCache } from '../lib/perf';
vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'test' }));
afterEach(() => { invalidateGetCache(); vi.unstubAllGlobals(); });
it('caches product reads briefly and bypasses cache on explicit refresh', async () => {
  let n = 0;
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ data: [{ id: ++n }] }), { status: 200 })); vi.stubGlobal('fetch', fetcher);
  expect((await api.getProducts({ limit: 200 })).data[0].id).toBe(1);
  expect((await api.getProducts({ limit: 200 })).data[0].id).toBe(1);
  expect((await api.getProducts({ limit: 200, fresh: true })).data[0].id).toBe(2);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(String(fetcher.mock.calls[1][0])).toContain('fresh=1');
});
it('invalidates cached product results after stock or sales changes', async () => {
  let n = 0;
  const fetcher = vi.fn(async (_url: string, options: RequestInit) => new Response(JSON.stringify({ data: options.method === 'POST' ? {} : [{ id: ++n }] }), { status: 200 })); vi.stubGlobal('fetch', fetcher);
  expect((await api.getProducts()).data[0].id).toBe(1);
  await api.adjustStock(1, { quantity: 2, type: 'in' });
  expect((await api.getProducts()).data[0].id).toBe(2);
});
