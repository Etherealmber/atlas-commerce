import { afterEach, describe, expect, it, vi } from 'vitest';
import { bumpCacheGen, doCacheGet, doCachePut, hasLiveCache, kvGetJson } from '../lib/cache';
import { runInDataScope } from '../lib/dataScope';

const URL = 'https://atlas-cache-test.upstash.io';
const TOKEN = 'test-only-upstash-token';
const env = {
  CACHE_BACKEND: 'upstash',
  UPSTASH_REDIS_REST_URL: URL,
  UPSTASH_REDIS_REST_TOKEN: TOKEN,
};

afterEach(() => vi.unstubAllGlobals());

function mockRedis() {
  const values = new Map<string, string>();
  const calls: { url: string; command: unknown[]; headers: Headers; redirect: RequestRedirect | undefined }[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const command = JSON.parse(String(init?.body)) as unknown[];
    const headers = new Headers(init?.headers);
    calls.push({ url: String(input), command, headers, redirect: init?.redirect });
    const name = String(command[0]);
    if (name === 'GET') {
      return Response.json({ result: values.get(String(command[1])) ?? null });
    }
    if (name === 'SET') {
      values.set(String(command[1]), String(command[2]));
      return Response.json({ result: 'OK' });
    }
    if (name === 'EVAL') {
      const key = String(command[3]);
      const minimum = Number(command[4]);
      const current = Math.max(Number(values.get(key) || 1), minimum) + 1;
      values.set(key, String(current));
      return Response.json({ result: current });
    }
    return Response.json({ error: 'unsupported command' }, { status: 400 });
  });
  vi.stubGlobal('fetch', fetcher);
  return { values, calls, fetcher };
}

function mockKv() {
  return {
    get: vi.fn(async () => null),
    put: vi.fn(async () => {}),
  } as unknown as KVNamespace;
}

describe('optional Upstash shared read cache', () => {
  it('uses the HTTPS REST endpoint for cache reads/writes and leaves KV consumers untouched', async () => {
    const redis = mockRedis();
    const kv = mockKv();
    const scope = `upstash-write-${crypto.randomUUID()}`;
    const key = `dashboard:${crypto.randomUUID()}`;

    await runInDataScope(scope, async () => {
      expect(hasLiveCache({ ...env, CACHE: kv })).toBe(true);
      await doCachePut(undefined, kv, key, { total: 7 }, 90, env);
      expect(await doCacheGet(undefined, kv, key, 90, env)).toEqual({ total: 7 });
    });

    expect(redis.fetcher).toHaveBeenCalled();
    expect(redis.calls.some((call) => call.command[0] === 'SET')).toBe(true);
    expect(redis.calls.every((call) => call.url === URL && call.headers.get('authorization') === `Bearer ${TOKEN}`)).toBe(true);
    expect(redis.calls.every((call) => call.redirect === 'manual')).toBe(true);
    expect(kv.get).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });

  it('reads a shared value from Redis under the current data scope', async () => {
    const redis = mockRedis();
    const scope = `upstash-read-${crypto.randomUUID()}`;
    const key = `catalog:${crypto.randomUUID()}`;
    redis.values.set(`${scope}|${key}`, JSON.stringify({ count: 3 }));

    const result = await runInDataScope(scope, () => kvGetJson(undefined, key, env));
    expect(result).toEqual({ count: 3 });
    expect(redis.calls.map((call) => call.command)).toContainEqual(['GET', `${scope}|${key}`]);
  });

  it('atomically advances the shared generation on a business mutation', async () => {
    const redis = mockRedis();
    const scope = `upstash-gen-${crypto.randomUUID()}`;

    await runInDataScope(scope, async () => {
      await bumpCacheGen(undefined, undefined, env);
      expect(await doCacheGet(undefined, undefined, 'dash', 60, env)).toBeNull();
    });

    const generationKey = `${scope}|cache:gen`;
    expect(redis.values.get(generationKey)).toBe('2');
    expect(redis.calls.some((call) => call.command[0] === 'EVAL' && call.command[3] === generationKey)).toBe(true);
  });

  it('treats Redis outages as cache misses and never fails the caller', async () => {
    const fetcher = vi.fn(async () => { throw new Error(`network error: ${TOKEN}`); });
    vi.stubGlobal('fetch', fetcher);
    const kv = mockKv();
    const scope = `upstash-down-${crypto.randomUUID()}`;

    const result = await runInDataScope(scope, () => doCacheGet(undefined, kv, `missing:${crypto.randomUUID()}`, 60, env));
    expect(result).toBeNull();
    await runInDataScope(scope, () => doCachePut(undefined, kv, `write:${crypto.randomUUID()}`, { ok: true }, 60, env));
    expect(kv.get).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalled();
  });

  it('rejects incomplete or non-Upstash endpoint configuration without calling the provider or KV', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const kv = mockKv();
    const invalid = { ...env, UPSTASH_REDIS_REST_URL: 'http://127.0.0.1:8080' };
    const scope = `upstash-invalid-${crypto.randomUUID()}`;

    await runInDataScope(scope, async () => {
      expect(hasLiveCache({ ...invalid, CACHE: undefined })).toBe(false);
      expect(await kvGetJson(kv, `invalid:${crypto.randomUUID()}`, invalid)).toBeNull();
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(kv.get).not.toHaveBeenCalled();
  });
});
