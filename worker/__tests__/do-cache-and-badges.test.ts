import { describe, expect, it } from 'vitest';
import { MobileHub } from '../durable/MobileHub';
import { checkRefreshLimit, doCacheGet, doCachePut, hasLiveCache, invalidateDashboardCache } from '../lib/cache';
import { afterBusinessMutation } from '../lib/delete-coord';

function makeDoNamespace() {
  const values = new Map<string, unknown>();
  const state: any = {
    storage: {
      async get(keyOrKeys: string | string[]) {
        if (Array.isArray(keyOrKeys)) {
          return new Map(keyOrKeys.filter((k) => values.has(k)).map((k) => [k, values.get(k)]));
        }
        return values.get(keyOrKeys);
      },
      async put(keyOrPatch: string | Record<string, unknown>, val?: unknown) {
        if (typeof keyOrPatch === 'string') {
          values.set(keyOrPatch, val);
          return;
        }
        for (const [k, v] of Object.entries(keyOrPatch)) values.set(k, v);
      },
    },
  };
  const hub = new MobileHub(state, {} as any);
  const calls = { count: 0 };
  const ns: any = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: (url: string | Request, init?: RequestInit) => {
        calls.count += 1;
        return hub.fetch(url instanceof Request ? url : new Request(url, init));
      },
    }),
  };
  return { hub, ns, values, calls };
}

describe('shared cache avoids Durable Object traffic on hot reads', () => {
  it('stores, serves, and invalidates snapshots through memory/KV without calling MobileHub', async () => {
    const { ns, calls } = makeDoNamespace();
    let kvGets = 0;
    let kvPuts = 0;
    const kv: any = {
      get: async () => { kvGets += 1; return null; },
      put: async () => { kvPuts += 1; },
    };

    expect(await doCacheGet(ns, kv, 'nav-badges', 300)).toBeNull();
    await doCachePut(ns, kv, 'nav-badges', { invoices_unpaid: 4, vr_open: 2 }, 300);

    const hit = await doCacheGet<{ invoices_unpaid: number; vr_open: number }>(ns, kv, 'nav-badges', 300);
    expect(hit).toEqual({ invoices_unpaid: 4, vr_open: 2 });
    expect(kvGets).toBeGreaterThan(0);
    expect(kvPuts).toBeGreaterThan(0);
    expect(calls.count).toBe(0);

    await invalidateDashboardCache(undefined, ns);
    expect(await doCacheGet(ns, kv, 'nav-badges', 300)).toBeNull();

    // afterBusinessMutation bumps the local/KV generation without an RPC to MobileHub.
    await doCachePut(ns, kv, 'clients:list', [{ id: 1 }], 300);
    expect(await doCacheGet(ns, kv, 'clients:list', 300)).toEqual([{ id: 1 }]);
    await afterBusinessMutation(undefined, ns);
    expect(await doCacheGet(ns, kv, 'clients:list', 300)).toBeNull();
    expect(calls.count).toBe(0);
  });

  it('detects live DO/KV bindings vs plain mock test objects', () => {
    expect(hasLiveCache(undefined)).toBe(false);
    expect(hasLiveCache({ CACHE: {} as any })).toBe(false);
    expect(hasLiveCache({ CACHE: { get: async () => null } as any })).toBe(true);
    expect(hasLiveCache({ MOBILE_HUB: { get: () => null } as any })).toBe(true);
  });

  it('enforces sliding-window refresh limit without touching D1 or KV', () => {
    const key = `test-refresh-${Date.now()}`;
    expect(checkRefreshLimit(key, 3, 60_000)).toEqual({ ok: true, remaining: 2 });
    expect(checkRefreshLimit(key, 3, 60_000)).toEqual({ ok: true, remaining: 1 });
    expect(checkRefreshLimit(key, 3, 60_000)).toEqual({ ok: true, remaining: 0 });
    const blocked = checkRefreshLimit(key, 3, 60_000);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.retryAfter).toBeGreaterThanOrEqual(1);
    }
  });
});
