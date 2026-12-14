import { describe, expect, it } from 'vitest';
import { checkRefreshLimit, doCacheGet, doCachePut, getCacheGen, hasLiveCache, invalidateDashboardCache } from '../lib/cache';
import { afterBusinessMutation } from '../lib/delete-coord';

describe('shared cache without Durable Object dependencies', () => {
  it('stores, serves, and invalidates snapshots in isolate memory', async () => {
    expect(await doCacheGet(undefined, 'nav-badges', 300)).toBeNull();
    await doCachePut(undefined, 'nav-badges', { invoices_unpaid: 4, vr_open: 2 }, 300, await getCacheGen(undefined));

    const hit = await doCacheGet<{ invoices_unpaid: number; vr_open: number }>(undefined, 'nav-badges', 300);
    expect(hit).toEqual({ invoices_unpaid: 4, vr_open: 2 });

    await invalidateDashboardCache(undefined);
    expect(await doCacheGet(undefined, 'nav-badges', 300)).toBeNull();

    await doCachePut(undefined, 'clients:list', [{ id: 1 }], 300, await getCacheGen(undefined));
    expect(await doCacheGet(undefined, 'clients:list', 300)).toEqual([{ id: 1 }]);
    await afterBusinessMutation(undefined);
    expect(await doCacheGet(undefined, 'clients:list', 300)).toBeNull();
  });

  it('detects live cache providers, not a Durable Object binding', () => {
    expect(hasLiveCache(undefined)).toBe(false);
    expect(hasLiveCache({ CACHE: {} as any })).toBe(false);
    expect(hasLiveCache({ CACHE: { get: async () => null } as any })).toBe(true);
    expect(hasLiveCache({ MOBILE_HUB: { get: () => null } } as any)).toBe(false);
  });

  it('enforces sliding-window refresh limit without touching D1 or KV', () => {
    const key = `test-refresh-${Date.now()}`;
    expect(checkRefreshLimit(key, 3, 60_000)).toEqual({ ok: true, remaining: 2 });
    expect(checkRefreshLimit(key, 3, 60_000)).toEqual({ ok: true, remaining: 1 });
    expect(checkRefreshLimit(key, 3, 60_000)).toEqual({ ok: true, remaining: 0 });
    const blocked = checkRefreshLimit(key, 3, 60_000);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.retryAfter).toBeGreaterThanOrEqual(1);
  });
});
