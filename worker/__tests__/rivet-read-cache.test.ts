import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import {
  READ_CACHE_MAX_ENTRIES,
  migrateReadCacheDb,
  readCacheActions,
} from '../../services/rivet-actors/read-cache.js';
import {
  RIVET_READ_CACHE_ACTOR_KEY,
  RIVET_READ_CACHE_FAILURE_COOLDOWN_MS,
  RIVET_READ_CACHE_MAX_BYTES,
  getRivetReadCacheValue,
  isRivetReadCacheEnabled,
  setRivetReadCacheValue,
  type RivetReadCacheActor,
  type RivetReadCacheClientFactory,
} from '../lib/rivetReadCache';
import {
  bumpCacheGen,
  doCacheGet,
  doCachePut,
  getCacheGen,
  kvGetJson,
} from '../lib/cache';
import { runInDataScope } from '../lib/dataScope';
import type { RivetClientConfig } from '../lib/rivetConfig';

const RIVET_ENDPOINT = 'https://haytamhgghts02-api.onrivet.dev';
const RIVET_TOKEN = 'test-only-rivet-read-cache-token';
const UPSTASH_URL = 'https://atlas-rivet-read-cache-test.upstash.io';
const UPSTASH_TOKEN = 'test-only-upstash-token';

const baseEnv = {
  CACHE_BACKEND: 'upstash',
  UPSTASH_REDIS_REST_URL: UPSTASH_URL,
  UPSTASH_REDIS_REST_TOKEN: UPSTASH_TOKEN,
  RIVET_ENDPOINT,
  RIVET_TOKEN,
  RIVET_READ_CACHE_BACKEND: 'rivet',
} as const;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function makeActorDb() {
  const sqlite = new DatabaseSync(':memory:');
  const execute = async (sql: string, ...params: unknown[]): Promise<any[]> => {
    const statement = sqlite.prepare(sql);
    if (/^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql)) {
      return statement.all(...(params as any[])).map((row: any) => ({ ...row }));
    }
    statement.run(...(params as any[]));
    return [];
  };
  const database = {
    execute,
    async transaction<T>(operation: (tx: { execute: typeof execute }) => Promise<T>): Promise<T> {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await operation(database);
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { sqlite, database };
}

function makeFakeActorFactory(initial?: Map<string, string>) {
  const store = initial ?? new Map<string, string>();
  const calls = { get: [] as string[], set: [] as { key: string; value: string; ttl_seconds: number }[], actorKeys: [] as (readonly string[])[] };
  let factoryConfig: RivetClientConfig | undefined;
  const actor: RivetReadCacheActor = {
    health: async () => ({ ok: true, schema: 1 }),
    get: async ({ key }) => {
      calls.get.push(key);
      const value = store.get(key);
      return value === undefined ? { hit: false } : { hit: true, value };
    },
    set: async ({ key, value, ttl_seconds }) => {
      calls.set.push({ key, value, ttl_seconds });
      store.set(key, value);
      return { ok: true };
    },
  };
  const factory: RivetReadCacheClientFactory = vi.fn((config: RivetClientConfig) => {
    factoryConfig = config;
    return {
      readCache: {
        getOrCreate: (key: readonly string[]) => {
          calls.actorKeys.push(key);
          return actor;
        },
      },
    };
  });
  return { actor, factory, store, calls, getConfig: () => factoryConfig };
}

function mockRedis() {
  const values = new Map<string, string>();
  const calls: unknown[][] = [];
  const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const command = JSON.parse(String(init?.body)) as unknown[];
    calls.push(command);
    if (command[0] === 'GET') return Response.json({ result: values.get(String(command[1])) ?? null });
    if (command[0] === 'SET') {
      values.set(String(command[1]), String(command[2]));
      return Response.json({ result: 'OK' });
    }
    if (command[0] === 'EVAL') {
      const key = String(command[3]);
      const minimum = Number(command[4]);
      const next = Math.max(Number(values.get(key) || 1), minimum) + 1;
      values.set(key, String(next));
      return Response.json({ result: next });
    }
    return Response.json({ error: 'unsupported' }, { status: 400 });
  });
  vi.stubGlobal('fetch', fetcher);
  return { values, calls, fetcher };
}

describe('Rivet readCache Actor', () => {
  it('stores, expires, validates, and evicts cached values in Actor SQLite', async () => {
    const { sqlite, database } = makeActorDb();
    try {
      await migrateReadCacheDb(database);
      const c = { db: database } as any;
      const now = 1_800_000_000_000;

      expect(await readCacheActions.health(c)).toEqual({ ok: true, schema: 1 });
      await expect(readCacheActions.set(c, { key: '', value: 'x', ttl_seconds: 60, now })).resolves.toMatchObject({ ok: false });
      await expect(readCacheActions.set(c, { key: 'k', value: 42, ttl_seconds: 60, now })).resolves.toMatchObject({ ok: false });
      await expect(readCacheActions.set(c, { key: 'k', value: 'x', ttl_seconds: 0, now })).resolves.toMatchObject({ ok: false });

      await expect(readCacheActions.set(c, { key: 'scope|dash:g1', value: '{"total":7}', ttl_seconds: 90, now })).resolves.toEqual({ ok: true });
      await expect(readCacheActions.get(c, { key: 'scope|dash:g1', now })).resolves.toEqual({ hit: true, value: '{"total":7}' });
      await expect(readCacheActions.get(c, { key: 'scope|dash:g1', now: now + 90_000 })).resolves.toEqual({ hit: false });
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM atlas_read_cache_entries').get()).toMatchObject({ n: 0 });

      const insert = sqlite.prepare(
        'INSERT INTO atlas_read_cache_entries (cache_key, value, expires_at, updated_at) VALUES (?, ?, ?, ?)',
      );
      for (let i = 0; i < READ_CACHE_MAX_ENTRIES + 5; i++) {
        insert.run(`old-${i}`, '1', now + 600_000, i);
      }
      await readCacheActions.set(c, { key: 'new-entry', value: '2', ttl_seconds: 60, now });
      const count = Number((sqlite.prepare('SELECT COUNT(*) AS n FROM atlas_read_cache_entries').get() as any).n);
      expect(count).toBeLessThanOrEqual(READ_CACHE_MAX_ENTRIES);
      expect(sqlite.prepare("SELECT value FROM atlas_read_cache_entries WHERE cache_key = 'new-entry'").get()).toMatchObject({ value: '2' });
    } finally {
      sqlite.close();
    }
  });
});

describe('Rivet readCache Worker helper', () => {
  it('requires the explicit flag and valid pinned Rivet configuration', () => {
    expect(isRivetReadCacheEnabled(undefined)).toBe(false);
    expect(isRivetReadCacheEnabled({ RIVET_ENDPOINT, RIVET_TOKEN })).toBe(false);
    expect(isRivetReadCacheEnabled({ ...baseEnv, RIVET_READ_CACHE_BACKEND: 'off' })).toBe(false);
    expect(isRivetReadCacheEnabled({ ...baseEnv, RIVET_ENDPOINT: 'https://evil.example' })).toBe(false);
    expect(isRivetReadCacheEnabled({ ...baseEnv, RIVET_TOKEN: '' })).toBe(false);
    expect(isRivetReadCacheEnabled(baseEnv)).toBe(true);
  });

  it('reads and writes serialized values through the fixed Actor key', async () => {
    const fake = makeFakeActorFactory();
    expect(await setRivetReadCacheValue(baseEnv, 'scope|dash:g1', '{"ok":true}', 120, fake.factory)).toBe(true);
    expect(await getRivetReadCacheValue(baseEnv, 'scope|dash:g1', fake.factory)).toEqual({ hit: true, value: '{"ok":true}' });
    expect(await getRivetReadCacheValue(baseEnv, 'scope|missing:g1', fake.factory)).toEqual({ hit: false, unavailable: false });

    expect(fake.getConfig()).toEqual({ endpoint: RIVET_ENDPOINT, token: RIVET_TOKEN });
    expect(fake.calls.actorKeys).toEqual([RIVET_READ_CACHE_ACTOR_KEY, RIVET_READ_CACHE_ACTOR_KEY, RIVET_READ_CACHE_ACTOR_KEY]);
    expect(fake.calls.set).toEqual([{ key: 'scope|dash:g1', value: '{"ok":true}', ttl_seconds: 120 }]);

    const before = fake.calls.set.length;
    expect(await setRivetReadCacheValue(baseEnv, 'scope|big:g1', 'x'.repeat(RIVET_READ_CACHE_MAX_BYTES + 1), 60, fake.factory)).toBe(false);
    expect(await getRivetReadCacheValue({ ...baseEnv, RIVET_READ_CACHE_BACKEND: 'off' }, 'scope|dash:g1', fake.factory)).toEqual({ hit: false, unavailable: false });
    expect(fake.calls.set).toHaveLength(before);
  });

  it('opens a short circuit after an Actor failure and resumes after the cooldown', async () => {
    vi.useFakeTimers();
    const failingFactory: RivetReadCacheClientFactory = vi.fn(() => ({
      readCache: {
        getOrCreate: () => ({
          health: async () => ({ ok: true }),
          get: async () => { throw new Error('private rivet failure'); },
          set: async () => ({ ok: true }),
        }),
      },
    }));
    const first = await getRivetReadCacheValue(baseEnv, 'scope|dash:g1', failingFactory);
    expect(first).toEqual({ hit: false, unavailable: true });
    expect(failingFactory).toHaveBeenCalledTimes(1);

    // Calls during the cooldown do not touch Rivet again.
    expect(await getRivetReadCacheValue(baseEnv, 'scope|dash:g1', failingFactory)).toEqual({ hit: false, unavailable: true });
    expect(await setRivetReadCacheValue(baseEnv, 'scope|dash:g1', '{}', 60, failingFactory)).toBe(false);
    expect(failingFactory).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RIVET_READ_CACHE_FAILURE_COOLDOWN_MS + 1);
    const healthy = makeFakeActorFactory();
    expect(await getRivetReadCacheValue(baseEnv, 'scope|dash:g1', healthy.factory)).toEqual({ hit: false, unavailable: false });
    expect(healthy.factory).toHaveBeenCalledTimes(1);
  });
});

describe('Rivet + Upstash shared read cache integration', () => {
  it('serves hot reads from Rivet before Upstash and falls through to Upstash on misses or bad Rivet values', async () => {
    const redis = mockRedis();
    const scope = `rivet-cache-read-${crypto.randomUUID()}`;
    const key = `clients:list:${crypto.randomUUID()}`;
    const fake = makeFakeActorFactory(new Map([
      [`${scope}|${key}`, JSON.stringify({ source: 'rivet' })],
    ]));
    redis.values.set(`${scope}|${key}`, JSON.stringify({ source: 'upstash' }));

    const result = await runInDataScope(scope, () => kvGetJson(undefined, key, baseEnv, fake.factory));
    expect(result).toEqual({ source: 'rivet' });
    expect(fake.calls.get).toEqual([`${scope}|${key}`]);
    expect(redis.calls.filter((command) => command[0] === 'GET')).toHaveLength(0);

    // Malformed Rivet entry is ignored and the Upstash fallback is parsed.
    const badKey = `alerts:center:${crypto.randomUUID()}`;
    const badStore = new Map([[`${scope}|${badKey}`, '{invalid json']]);
    const badFake = makeFakeActorFactory(badStore);
    redis.values.set(`${scope}|${badKey}`, JSON.stringify({ source: 'upstash-fallback' }));
    const fallbackResult = await runInDataScope(scope, () => kvGetJson(undefined, badKey, baseEnv, badFake.factory));
    expect(fallbackResult).toEqual({ source: 'upstash-fallback' });
    expect(redis.calls.map((command) => command[0])).toContain('GET');

    // A Rivet miss also reads Upstash.
    const missKey = `vendors:list:${crypto.randomUUID()}`;
    const missFake = makeFakeActorFactory();
    redis.values.set(`${scope}|${missKey}`, JSON.stringify({ source: 'upstash-miss' }));
    expect(await runInDataScope(scope, () => kvGetJson(undefined, missKey, baseEnv, missFake.factory))).toEqual({ source: 'upstash-miss' });
  });

  it('writes both stores and invalidates through the Upstash generation, never reading the old Rivet key', async () => {
    const redis = mockRedis();
    const scope = `rivet-cache-gen-${crypto.randomUUID()}`;
    const key = 'alerts:center';
    const fake = makeFakeActorFactory();

    await runInDataScope(scope, async () => {
      const generation = await getCacheGen(undefined, baseEnv);
      expect(generation).toBe(1);
      await doCachePut(undefined, key, [{ id: 1, label: 'old' }], 120, generation, baseEnv, fake.factory);

      expect(fake.store.get(`${scope}|${key}:g1`)).toBe(JSON.stringify([{ id: 1, label: 'old' }]));
      expect(redis.values.get(`${scope}|${key}:g1`)).toBe(JSON.stringify([{ id: 1, label: 'old' }]));
      expect(fake.calls.set[0]).toEqual({ key: `${scope}|${key}:g1`, value: JSON.stringify([{ id: 1, label: 'old' }]), ttl_seconds: 120 });

      await bumpCacheGen(undefined, baseEnv);
      expect(redis.values.get(`${scope}|cache:gen`)).toBe('2');

      // Same isolate memory is cleared and the new generation misses in Rivet,
      // then falls back to Upstash. The old g1 Rivet entry is never requested.
      const stale = await doCacheGet(undefined, key, 120, baseEnv, undefined, fake.factory);
      expect(stale).toBeNull();
      expect(fake.calls.get).toEqual([`${scope}|${key}:g2`]);
      expect(redis.calls.some((command) => command[0] === 'GET' && command[1] === `${scope}|${key}:g2`)).toBe(true);

      await doCachePut(undefined, key, [{ id: 2, label: 'new' }], 120, 2, baseEnv, fake.factory);
      expect(fake.store.get(`${scope}|${key}:g2`)).toBe(JSON.stringify([{ id: 2, label: 'new' }]));
      expect(fake.calls.get).not.toContain(`${scope}|${key}:g1`);
    });
  });

  it('keeps Upstash fallback working when Rivet fails and does not fail callers', async () => {
    vi.useFakeTimers();
    try {
      const redis = mockRedis();
      const scope = `rivet-cache-fail-${crypto.randomUUID()}`;
      const key = `receipts:list:${crypto.randomUUID()}`;
      redis.values.set(`${scope}|${key}`, JSON.stringify({ source: 'upstash-fallback' }));
      const failingFactory: RivetReadCacheClientFactory = vi.fn(() => ({
        readCache: {
          getOrCreate: () => ({
            health: async () => ({ ok: true }),
            get: async () => { throw new Error('private rivet error'); },
            set: async () => { throw new Error('private rivet write error'); },
          }),
        },
      }));

      const hit = await runInDataScope(scope, () => kvGetJson(undefined, key, baseEnv, failingFactory));
      expect(hit).toEqual({ source: 'upstash-fallback' });
      expect(failingFactory).toHaveBeenCalledTimes(1);

      const writeKey = `bills:list:${crypto.randomUUID()}`;
      await expect(runInDataScope(scope, () => doCachePut(undefined, writeKey, { ok: true }, 60, 1, baseEnv, failingFactory))).resolves.toBeUndefined();
      expect(redis.values.get(`${scope}|${writeKey}:g1`)).toBe(JSON.stringify({ ok: true }));
      expect(failingFactory).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(RIVET_READ_CACHE_FAILURE_COOLDOWN_MS + 1);
    } finally {
      vi.useRealTimers();
    }
  });
});
