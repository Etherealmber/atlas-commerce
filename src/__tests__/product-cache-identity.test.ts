// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
const context = vi.hoisted(() => ({ base: 'https://first.example', token: 'same-token', lang: 'fr' }));
vi.mock('../config', () => ({ getApiBase: () => context.base, isNativeApp: () => false }));
vi.mock('../auth', () => ({ getToken: () => context.token, clearToken: vi.fn(), refreshSessionRole: vi.fn(), getRefreshedTokenFor: vi.fn() }));
vi.mock('../i18n/core', () => ({ getLang: () => context.lang }));
vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'test' }));
import { api } from '../api';
import { invalidateGetCache } from '../lib/perf';
afterEach(() => { invalidateGetCache(); vi.unstubAllGlobals(); });
it('never shares a cached product between API origins, languages or accounts', async () => {
  let n = 0; const fetcher = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: ++n }] }), { status: 200 })); vi.stubGlobal('fetch', fetcher);
  expect((await api.getProducts()).data[0].id).toBe(1);
  context.base = 'https://second.example'; expect((await api.getProducts()).data[0].id).toBe(2);
  context.lang = 'en'; expect((await api.getProducts()).data[0].id).toBe(3);
  context.token = 'other-token'; expect((await api.getProducts()).data[0].id).toBe(4);
  expect(fetcher).toHaveBeenCalledTimes(4);
});
