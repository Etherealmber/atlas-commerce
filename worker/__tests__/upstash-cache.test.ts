import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bumpCacheGen, doCacheGet, doCachePut, getCacheGen, getCacheMetrics, hasLiveCache, kvGetJson, settingsCacheKey } from '../lib/cache';
import { runInDataScope } from '../lib/dataScope';
import { installUpstashRustProtocolForTest } from '../lib/upstashRustWasm';
import {
  UpstashRedisRestCache,
  resolveUpstashRedisCredentials,
  upstashFailureCategory,
  upstashRedisConfig,
} from '../lib/upstashRedisCache';
import { upstashTestRustProtocol } from './fixtures/upstashRustProtocol';

const URL = 'https://atlas-cache-test.upstash.io';
const TOKEN = 'test-only-upstash-token';
const env = {
  CACHE_BACKEND: 'upstash',
  UPSTASH_REDIS_REST_URL: URL,
  UPSTASH_REDIS_REST_TOKEN: TOKEN,
};

let restoreUpstashProtocol: (() => void) | undefined;

beforeEach(() => {
  restoreUpstashProtocol = installUpstashRustProtocolForTest(upstashTestRustProtocol);
});

afterEach(() => {
  restoreUpstashProtocol?.();
  restoreUpstashProtocol = undefined;
  vi.unstubAllGlobals();
});

function mockRedis() {
  const values = new Map<string, string>();
  const calls: { url: string; command: unknown[]; headers: Headers; redirect: RequestRedirect | undefined; init: RequestInit }[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const command = JSON.parse(String(init.body)) as unknown[];
    const headers = new Headers(init.headers);
    calls.push({ url: String(input), command, headers, redirect: init.redirect, init });
    const name = String(command[0]);
    if (name === 'PING') return Response.json({ result: 'PONG' });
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

async function putInCurrentGeneration(
  kv: KVNamespace | undefined,
  key: string,
  value: unknown,
  ttlSeconds: number,
  providerEnv?: typeof env,
): Promise<void> {
  const generation = await getCacheGen(kv, providerEnv);
  await doCachePut(kv, key, value, ttlSeconds, generation, providerEnv);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

describe('optional Upstash shared read cache', () => {
  it('resolves read/write and optional read-only Worker bindings without accepting masked tokens', () => {
    const resolved = resolveUpstashRedisCredentials({
      UPSTASH_REDIS_REST_URL: ` ${URL} \n`,
      UPSTASH_REDIS_REST_TOKEN: ' read-write-test-token\r\n',
      UPSTASH_REDIS_REST_READONLY_TOKEN: '\tread-only-test-token \n',
    });
    expect(resolved).toEqual({
      source: 'worker_env',
      url: URL,
      urlReason: null,
      readWriteToken: 'read-write-test-token',
      readWriteReason: null,
      readOnlyToken: 'read-only-test-token',
      readOnlyReason: null,
      readToken: 'read-only-test-token',
      readTokenMode: 'readonly',
      readTokenReason: null,
    });

    const fallback = resolveUpstashRedisCredentials({
      UPSTASH_REDIS_REST_URL: URL,
      UPSTASH_REDIS_REST_TOKEN: ' read-write-test-token\n',
      UPSTASH_REDIS_REST_READONLY_TOKEN: ' \t\n ',
    });
    expect(fallback).toMatchObject({
      readWriteToken: 'read-write-test-token',
      readOnlyToken: null,
      readOnlyReason: 'token_missing',
      readToken: 'read-write-test-token',
      readTokenMode: 'fallback_rw',
      readTokenReason: null,
    });

    const masked = resolveUpstashRedisCredentials({
      UPSTASH_REDIS_REST_URL: URL,
      UPSTASH_REDIS_REST_TOKEN: '••••••••',
      UPSTASH_REDIS_REST_READONLY_TOKEN: 'read-only-test-token',
    });
    expect(masked.readWriteToken).toBeNull();
    expect(masked.readWriteReason).toBe('token_masked');
    expect(masked.readOnlyToken).toBe('read-only-test-token');
    expect(upstashRedisConfig({ UPSTASH_REDIS_REST_URL: URL, UPSTASH_REDIS_REST_TOKEN: '********' })).toBeNull();

    const invalidReadOnlyToken = 'x\ny';
    const invalidHeaderTokens = resolveUpstashRedisCredentials({
      UPSTASH_REDIS_REST_URL: URL,
      UPSTASH_REDIS_REST_TOKEN: 'ab cd',
      UPSTASH_REDIS_REST_READONLY_TOKEN: invalidReadOnlyToken,
    });
    expect(invalidHeaderTokens).toMatchObject({
      readWriteToken: null,
      readWriteReason: 'invalid_token_header_chars',
      readWriteTokenByteLength: 5,
      readWriteInvalidCharacterPosition: 2,
      readOnlyToken: null,
      readOnlyReason: 'invalid_token_header_chars',
      readOnlyTokenByteLength: 3,
      readOnlyInvalidCharacterPosition: 1,
      readToken: null,
      readTokenMode: 'unavailable',
      readTokenReason: 'invalid_token_header_chars',
      readTokenByteLength: 3,
      readTokenInvalidCharacterPosition: 1,
    });
    expect(JSON.stringify(invalidHeaderTokens)).not.toContain('ab cd');
    expect(JSON.stringify(invalidHeaderTokens)).not.toContain(invalidReadOnlyToken);
  });

  it('normalizes quoted dotenv assignments and accidental Bearer prefixes', () => {
    const resolved = resolveUpstashRedisCredentials({
      UPSTASH_REDIS_REST_URL: `"UPSTASH_REDIS_REST_URL = ${URL}"`,
      UPSTASH_REDIS_REST_TOKEN: `UPSTASH_REDIS_REST_TOKEN = 'Bearer ${TOKEN}'`,
      UPSTASH_REDIS_REST_READONLY_TOKEN: '"UPSTASH_REDIS_REST_READONLY_TOKEN = Bearer read-only-test-token"',
    });

    expect(resolved).toMatchObject({
      url: URL,
      urlReason: null,
      readWriteToken: TOKEN,
      readWriteReason: null,
      readOnlyToken: 'read-only-test-token',
      readOnlyReason: null,
      readToken: 'read-only-test-token',
      readTokenMode: 'readonly',
      readTokenReason: null,
    });
  });

  it('normalizes quoted URL and bearer bindings passed directly to the REST client', async () => {
    const redis = mockRedis();
    const client = new UpstashRedisRestCache(`  "${URL}"  `, `  'Bearer ${TOKEN}'  `);

    expect(await client.ping()).toBe(true);
    expect(redis.calls[0]?.url).toBe(URL);
    expect(redis.calls[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('validates the REST endpoint and uses the documented bearer-authenticated PING command', async () => {
    expect(upstashRedisConfig({ UPSTASH_REDIS_REST_URL: `${URL}/`, UPSTASH_REDIS_REST_TOKEN: TOKEN })).toEqual({ url: URL, token: TOKEN });
    for (const invalid of [
      'http://atlas-cache-test.upstash.io',
      'https://upstash.io.attacker.example',
      'https://user:pass@atlas-cache-test.upstash.io',
      `${URL}/ping`,
      `${URL}/?token=secret`,
    ]) {
      expect(upstashRedisConfig({ UPSTASH_REDIS_REST_URL: invalid, UPSTASH_REDIS_REST_TOKEN: TOKEN })).toBeNull();
    }

    const redis = mockRedis();
    const client = new UpstashRedisRestCache(` ${URL} \n`, ` ${TOKEN}\r\n`);
    expect(await client.ping()).toBe(true);
    expect(redis.calls).toHaveLength(1);
    expect(redis.calls[0]).toMatchObject({
      url: URL,
      command: ['PING'],
      redirect: 'manual',
    });
    expect(Object.keys(redis.calls[0].init).sort()).toEqual(['body', 'headers', 'method', 'redirect', 'signal']);
    expect(redis.calls[0].init.method).toBe('POST');
    expect(redis.calls[0].init.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    });
    expect(redis.calls[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(redis.calls[0].headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(redis.calls[0].headers.get('content-type')).toBe('application/json');
    expect(redis.calls[0].headers.has('cache-control')).toBe(false);
  });

  it('rejects invalid bearer header characters before calling fetch and reports only byte offsets', async () => {
    const invalidToken = 'safe\nsecret';
    const fetcher = vi.fn(async () => Response.json({ result: 'PONG' }));
    const probe = await new UpstashRedisRestCache(URL, invalidToken, fetcher).probePing();

    expect(probe).toMatchObject({
      attempted: false,
      connected: false,
      category: 'invalid_configuration',
      diagnostic: {
        stage: 'configuration',
        reason: 'invalid_token_header_chars',
        credentialSource: 'worker_env',
        tokenByteLength: 11,
        invalidCharacterPosition: 4,
      },
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(JSON.stringify(probe)).not.toContain(invalidToken);
    expect(JSON.stringify(probe)).not.toContain('secret');
  });

  it('classifies an upstream credential rejection without retaining provider details', async () => {
    const client = new UpstashRedisRestCache(URL, TOKEN, async () => Response.json({ error: `invalid token ${TOKEN}` }, { status: 401 }));
    let failure: unknown;
    try { await client.ping(); } catch (error) { failure = error; }
    expect(upstashFailureCategory(failure)).toBe('auth_rejected');
    expect(String(failure)).not.toContain(TOKEN);
  });

  it('classifies a safe transport cause and logs only the safe error name and classification', async () => {
    const transportError = new TypeError(`connect failed with secret ${TOKEN} at ${URL}; Authorization: Bearer unrelated-secret`);
    Object.defineProperty(transportError, 'cause', {
      value: Object.assign(new Error(`connect ECONNREFUSED to private endpoint ${TOKEN} at ${URL}`), { code: 'ECONNREFUSED' }),
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const client = new UpstashRedisRestCache(URL, TOKEN, async () => { throw transportError; });
      const probe = await client.probePing();
      expect(probe).toMatchObject({
        attempted: true,
        connected: false,
        category: 'network_error',
        diagnostic: {
          stage: 'fetch', httpStatus: null, credentialSource: 'worker_env',
          reason: 'connection_refused', errorName: 'TypeError',
        },
      });
      const safeLog = JSON.stringify(log.mock.calls);
      expect(safeLog).toContain('TypeError');
      expect(safeLog).toContain('connection_refused');
      for (const privateValue of [TOKEN, URL, 'private endpoint']) {
        expect(JSON.stringify(probe)).not.toContain(privateValue);
        expect(safeLog).not.toContain(privateValue);
      }
    } finally {
      log.mockRestore();
    }
  });

  it('returns secret-free fetch and HTTP diagnostics with measured REST round-trip time', async () => {
    const networkFailure = new UpstashRedisRestCache(URL, TOKEN, async () => {
      throw new TypeError(`network blocked for ${TOKEN}`);
    });
    const networkProbe = await networkFailure.probePing();
    expect(networkProbe).toMatchObject({
      attempted: true,
      connected: false,
      category: 'network_error',
      diagnostic: {
        stage: 'fetch',
        httpStatus: null,
        credentialSource: 'worker_env',
        reason: 'fetch_rejected',
      },
    });
    expect(networkProbe.latencyMs).not.toBeNull();
    expect(networkProbe.diagnostic).not.toHaveProperty('fetchMessage');
    expect(JSON.stringify(networkProbe)).not.toContain(TOKEN);

    const rejected = new UpstashRedisRestCache(URL, TOKEN, async () => Response.json({ error: `invalid token ${TOKEN}` }, { status: 401 }));
    const httpProbe = await rejected.probePing();
    expect(httpProbe).toMatchObject({
      attempted: true,
      connected: false,
      category: 'auth_rejected',
      diagnostic: {
        stage: 'upstash_http',
        httpStatus: 401,
        credentialSource: 'worker_env',
        reason: 'auth_rejected',
      },
    });
    expect(JSON.stringify(httpProbe)).not.toContain(TOKEN);
  });

  it('rejects any upstream error field, even when its value is null', async () => {
    const client = new UpstashRedisRestCache(URL, TOKEN, async () => Response.json({ result: 'PONG', error: null }));
    await expect(client.ping()).rejects.toMatchObject({ category: 'command_error' });
  });

  it('classifies Upstash error-only payloads as command errors', async () => {
    const client = new UpstashRedisRestCache(URL, TOKEN, async () => Response.json({ error: 'ERR invalid command' }));
    await expect(client.ping()).rejects.toMatchObject({ category: 'command_error' });
  });

  it('falls back to JSON when the preferred command builder fails', async () => {
    const restore = installUpstashRustProtocolForTest({
      ...upstashTestRustProtocol,
      buildCommand() { throw new Error('upstash_cache_rust_command_invalid'); },
    });
    try {
      const redis = mockRedis();
      const probe = await new UpstashRedisRestCache(URL, TOKEN).probePing();
      expect(probe).toMatchObject({ attempted: true, connected: true, category: null });
      expect(redis.calls[0]?.command).toEqual(['PING']);
    } finally {
      restore();
    }
  });

  it('keeps the Upstash health PING and shared cache live when the optional WASM core is absent', async () => {
    restoreUpstashProtocol?.();
    restoreUpstashProtocol = installUpstashRustProtocolForTest(null);
    const redis = mockRedis();
    const client = new UpstashRedisRestCache(URL, TOKEN);

    const probe = await client.probePing();
    expect(probe).toMatchObject({ attempted: true, connected: true, category: null });
    expect(redis.calls[0]?.command).toEqual(['PING']);

    const kv = mockKv();
    const scope = `upstash-json-fallback-${crypto.randomUUID()}`;
    const key = `dashboard:${crypto.randomUUID()}`;
    await runInDataScope(scope, async () => {
      await putInCurrentGeneration(kv, key, { source: 'json-fallback' }, 90, env);
      expect(await doCacheGet(kv, key, 90, env)).toEqual({ source: 'json-fallback' });
    });

    expect(hasLiveCache({ ...env, CACHE: kv })).toBe(true);
    expect(redis.calls.some((call) => call.command[0] === 'SET')).toBe(true);
    expect(getCacheMetrics(kv, env)).toMatchObject({ backend: 'upstash', wasmReady: false });
    expect(kv.get).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });

  it('falls back to JSON validation when the preferred protocol throws at runtime', async () => {
    const restore = installUpstashRustProtocolForTest({
      ...upstashTestRustProtocol,
      validateResponse() { throw new Error(`wasm trap with secret ${TOKEN}`); },
    });
    try {
      const redis = mockRedis();
      const probe = await new UpstashRedisRestCache(URL, TOKEN).probePing();
      expect(probe).toMatchObject({ attempted: true, connected: true, category: null });
      expect(redis.fetcher).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(probe)).not.toContain(TOKEN);
    } finally {
      restore();
    }
  });

  it('does not report KV as live when an explicitly selected Upstash backend is unconfigured', () => {
    const kv = mockKv();
    expect(hasLiveCache({ CACHE: kv, CACHE_BACKEND: 'upstash' })).toBe(false);
    expect(hasLiveCache({ CACHE: kv, CACHE_BACKEND: 'upstash', UPSTASH_REDIS_REST_URL: 'http://invalid', UPSTASH_REDIS_REST_TOKEN: TOKEN })).toBe(false);
    expect(hasLiveCache({ CACHE_BACKEND: 'upstash', UPSTASH_REDIS_REST_URL: URL, UPSTASH_REDIS_REST_READONLY_TOKEN: TOKEN })).toBe(false);
    expect(hasLiveCache({ CACHE: kv, CACHE_BACKEND: 'cloudflare' })).toBe(true);
    expect(hasLiveCache({ CACHE: kv })).toBe(true);
    expect(hasLiveCache({ CACHE_BACKEND: 'upstash', UPSTASH_REDIS_REST_URL: URL, UPSTASH_REDIS_REST_TOKEN: TOKEN })).toBe(true);
  });

  it('uses HTTPS GET and SET EX for shared cache reads/writes and leaves KV consumers untouched', async () => {
    const redis = mockRedis();
    const kv = mockKv();
    const scope = `upstash-write-${crypto.randomUUID()}`;
    const key = `dashboard:${crypto.randomUUID()}`;
    const before = getCacheMetrics(kv, env);

    await runInDataScope(scope, async () => {
      expect(hasLiveCache({ ...env, CACHE: kv })).toBe(true);
      await putInCurrentGeneration(kv, key, { total: 7 }, 90, env);
      expect(await doCacheGet(kv, key, 90, env)).toEqual({ total: 7 });
    });

    expect(redis.fetcher).toHaveBeenCalled();
    expect(redis.calls.map((call) => call.command)).toEqual([
      ['GET', `${scope}|cache:gen`],
      ['SET', `${scope}|${key}:g1`, JSON.stringify({ total: 7 }), 'EX', 90],
    ]);
    expect(redis.calls.every((call) => call.url === URL && call.headers.get('authorization') === `Bearer ${TOKEN}`)).toBe(true);
    expect(redis.calls.every((call) => call.redirect === 'manual')).toBe(true);
    expect(kv.get).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();

    const after = getCacheMetrics(kv, env);
    expect(after).toMatchObject({
      backend: 'upstash', scope: 'worker_isolate',
      hits: before.hits + 1, writes: before.writes + 1,
      errors: before.errors, write_errors: before.write_errors,
    });
    expect(JSON.stringify(after)).not.toContain(key);
    expect(JSON.stringify(after)).not.toContain('total');
    expect(JSON.stringify(after)).not.toContain(TOKEN);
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
      await bumpCacheGen(undefined, env);
      expect(await doCacheGet(undefined, 'dash', 60, env)).toBeNull();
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

    const result = await runInDataScope(scope, () => doCacheGet(kv, `missing:${crypto.randomUUID()}`, 60, env));
    expect(result).toBeNull();
    await runInDataScope(scope, () => putInCurrentGeneration(kv, `write:${crypto.randomUUID()}`, { ok: true }, 60, env));
    expect(kv.get).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalled();
  });

  it('keeps cache writes fail-soft and exposes only sanitized operation failure metadata', async () => {
    const scope = `upstash-set-error-${crypto.randomUUID()}`;
    const key = `private-cache-key-${crypto.randomUUID()}`;
    const privateValue = 'private-cache-value';
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const command = JSON.parse(String(init?.body)) as unknown[];
      if (command[0] === 'GET') return Response.json({ result: null });
      throw new Error(`provider failure includes ${TOKEN} ${privateValue}`);
    });
    vi.stubGlobal('fetch', fetcher);
    const before = getCacheMetrics(undefined, env);

    await expect(runInDataScope(scope, () => putInCurrentGeneration(undefined, key, { privateValue }, 60, env))).resolves.toBeUndefined();

    const after = getCacheMetrics(undefined, env);
    expect(after).toMatchObject({
      backend: 'upstash', scope: 'worker_isolate',
      errors: before.errors + 1, write_errors: before.write_errors + 1,
      last_failure: {
        operation: 'cache_write',
        category: 'network_error',
        diagnostic: {
          stage: 'fetch', httpStatus: null, credentialSource: 'worker_env', reason: 'fetch_rejected',
        },
      },
    });
    expect(after.writes).toBe(before.writes);
    expect(JSON.stringify(after)).not.toContain(key);
    expect(JSON.stringify(after)).not.toContain(privateValue);
    expect(JSON.stringify(after)).not.toContain(TOKEN);
    expect(fetcher).toHaveBeenCalledTimes(2);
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

  it('uses shared values only after a successful generation lookup', async () => {
    const redis = mockRedis();
    const scope = `upstash-shared-gen-${crypto.randomUUID()}`;
    const key = `settings:${crypto.randomUUID()}`;
    redis.values.set(`${scope}|cache:gen`, '7');
    redis.values.set(`${scope}|${key}:g7`, JSON.stringify({ source: 'shared' }));

    const result = await runInDataScope(scope, () => doCacheGet(undefined, key, 60, env));
    expect(result).toEqual({ source: 'shared' });
    expect(redis.calls.map((call) => call.command)).toEqual([
      ['GET', `${scope}|cache:gen`],
      ['GET', `${scope}|${key}:g7`],
    ]);

    const settingsKey = await runInDataScope(scope, () => settingsCacheKey(undefined, env));
    expect(settingsKey).toBe('settings:g7');
  });

  it('discards a generation GET that resolves after a newer bump', async () => {
    const scope = `upstash-stale-gen-${crypto.randomUUID()}`;
    const generationKey = `${scope}|cache:gen`;
    const values = new Map<string, string>([[generationKey, '1']]);
    const readStarted = deferred<void>();
    const staleRead = deferred<Response>();
    let delayFirstRead = true;
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const command = JSON.parse(String(init?.body)) as unknown[];
      if (command[0] === 'GET' && String(command[1]) === generationKey && delayFirstRead) {
        delayFirstRead = false;
        readStarted.resolve();
        return await staleRead.promise;
      }
      if (command[0] === 'GET') return Response.json({ result: values.get(String(command[1])) ?? null });
      if (command[0] === 'EVAL') {
        const key = String(command[3]);
        const minimum = Number(command[4]);
        const next = Math.max(Number(values.get(key) || 1), minimum) + 1;
        values.set(key, String(next));
        return Response.json({ result: next });
      }
      return Response.json({ error: 'unexpected command' }, { status: 400 });
    });
    vi.stubGlobal('fetch', fetcher);

    const pendingRead = runInDataScope(scope, () => getCacheGen(undefined, env));
    await readStarted.promise;
    await runInDataScope(scope, () => bumpCacheGen(undefined, env));
    expect(values.get(generationKey)).toBe('2');

    staleRead.resolve(Response.json({ result: '1' }));
    await expect(pendingRead).resolves.toBeNull();
    expect(await runInDataScope(scope, () => getCacheGen(undefined, env))).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('stores a pre-mutation cache fill under its captured generation', async () => {
    const redis = mockRedis();
    const scope = `upstash-pre-mutation-fill-${crypto.randomUUID()}`;
    const key = `catalog:${crypto.randomUUID()}`;

    await runInDataScope(scope, async () => {
      const generationBeforeRead = await getCacheGen(undefined, env);
      expect(generationBeforeRead).toBe(1);

      await bumpCacheGen(undefined, env);
      await doCachePut(undefined, key, { source: 'pre-mutation snapshot' }, 60, generationBeforeRead, env);

      expect(await doCacheGet(undefined, key, 60, env)).toBeNull();
    });

    expect(redis.calls.map((call) => call.command)).toContainEqual([
      'SET', `${scope}|${key}:g1`, JSON.stringify({ source: 'pre-mutation snapshot' }), 'EX', 60,
    ]);
    expect(redis.calls.some((call) => call.command[0] === 'SET' && String(call.command[1]).endsWith(':g2'))).toBe(false);
  });

  it('distinguishes invalid stored-cache JSON from an invalid HTTP JSON body', async () => {
    const invalidHttpJson = new UpstashRedisRestCache(URL, TOKEN, async () => new Response('not-json'));
    const httpProbe = await invalidHttpJson.probePing();
    expect(httpProbe.diagnostic).toMatchObject({ stage: 'response', reason: 'json_parse_failed' });

    const redis = mockRedis();
    const scope = `upstash-invalid-cache-json-${crypto.randomUUID()}`;
    const key = `catalog:${crypto.randomUUID()}`;
    redis.values.set(`${scope}|cache:gen`, '9');
    redis.values.set(`${scope}|${key}:g9`, '{invalid cache json');
    await runInDataScope(scope, () => doCacheGet(undefined, key, 60, env));

    expect(getCacheMetrics(undefined, env).last_failure).toMatchObject({
      operation: 'cache_read',
      category: 'invalid_response',
      diagnostic: { stage: 'response', reason: 'cache_value_json_invalid' },
    });
  });

  it('reports sanitized generation-read failures and clears the detail after a successful retry', async () => {
    const host = `cache-${crypto.randomUUID().replace(/-/g, '')}.upstash.io`;
    const diagnosticEnv = { ...env, UPSTASH_REDIS_REST_URL: `https://${host}` };
    let rejectGenerationRead = true;
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const command = JSON.parse(String(init?.body)) as unknown[];
      if (rejectGenerationRead && command[0] === 'GET' && String(command[1]).endsWith('|cache:gen')) {
        rejectGenerationRead = false;
        return Response.json({ error: `private upstream detail ${TOKEN}` }, { status: 503 });
      }
      return Response.json({ result: null });
    });
    vi.stubGlobal('fetch', fetcher);
    const key = `private-cache-key-${crypto.randomUUID()}`;
    const scope = `upstash-diagnostic-${crypto.randomUUID()}`;

    expect(await runInDataScope(scope, () => doCacheGet(undefined, key, 60, diagnosticEnv))).toBeNull();
    const failed = getCacheMetrics(undefined, diagnosticEnv);
    expect(failed.last_failure).toMatchObject({
      operation: 'generation_read',
      category: 'http_error',
      diagnostic: {
        stage: 'upstash_http', httpStatus: 503,
        credentialSource: 'worker_env', reason: 'upstream_http_error',
      },
    });
    expect(JSON.stringify(failed)).not.toContain(TOKEN);
    expect(JSON.stringify(failed)).not.toContain('private upstream detail');
    expect(JSON.stringify(failed)).not.toContain(key);

    await runInDataScope(scope, () => doCacheGet(undefined, key, 60, diagnosticEnv));
    expect(getCacheMetrics(undefined, diagnosticEnv).last_failure).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('skips generic and settings cache reads and writes when generation lookup is unavailable', async () => {
    const calls: unknown[][] = [];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)) as unknown[]);
      return Response.json({ error: 'temporarily unavailable' }, { status: 503 });
    });
    vi.stubGlobal('fetch', fetcher);
    const scope = `upstash-no-gen-${crypto.randomUUID()}`;

    const result = await runInDataScope(scope, async () => {
      const generation = await getCacheGen(undefined, env);
      const hit = await doCacheGet(undefined, 'catalog:list', 60, env, generation);
      await doCachePut(undefined, 'catalog:list', [{ id: 1 }], 60, generation, env);
      const settingsKey = await settingsCacheKey(undefined, env);
      return { hit, settingsKey };
    });

    expect(result).toEqual({ hit: null, settingsKey: null });
    expect(calls).toHaveLength(2);
    expect(calls.every((command) => command[0] === 'GET' && command[1] === `${scope}|cache:gen`)).toBe(true);
  });

  it('keeps reads bypassed after a failed shared invalidation instead of reusing its old generation', async () => {
    const values = new Map<string, string>([
      ['cache:gen', '1'],
      ['cached:list:g1', JSON.stringify([{ stale: true }])],
    ]);
    const calls: unknown[][] = [];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const command = JSON.parse(String(init?.body)) as unknown[];
      calls.push(command);
      if (command[0] === 'GET') return Response.json({ result: values.get(String(command[1])) ?? null });
      if (command[0] === 'EVAL') return Response.json({ error: 'write failed' }, { status: 503 });
      if (command[0] === 'SET') {
        values.set(String(command[1]), String(command[2]));
        return Response.json({ result: 'OK' });
      }
      return Response.json({ error: 'unexpected command' }, { status: 400 });
    });
    vi.stubGlobal('fetch', fetcher);
    const scope = `upstash-bump-failed-${crypto.randomUUID()}`;

    await runInDataScope(scope, async () => {
      values.set(`${scope}|cache:gen`, '1');
      values.set(`${scope}|cached:list:g1`, JSON.stringify([{ stale: true }]));
      expect(await doCacheGet(undefined, 'cached:list', 60, env)).toEqual([{ stale: true }]);
      await bumpCacheGen(undefined, env);
      const commandCount = calls.length;
      expect(await doCacheGet(undefined, 'cached:list', 60, env)).toBeNull();
      await doCachePut(undefined, 'cached:list', [{ fresh: true }], 60, null, env);
      expect(calls).toHaveLength(commandCount);
    });
  });

  it('does not carry a cached generation across KV and Upstash backend switches', async () => {
    const redis = mockRedis();
    const scope = `upstash-backend-switch-${crypto.randomUUID()}`;
    const key = `vendors:list:${crypto.randomUUID()}`;
    redis.values.set(`${scope}|cache:gen`, '5');
    redis.values.set(`${scope}|${key}:g5`, JSON.stringify({ source: 'upstash' }));
    const kvValues = new Map<string, string>([
      ['cache:gen', '1'],
      [`${key}:g1`, JSON.stringify({ source: 'kv' })],
      [`${key}:g5`, JSON.stringify({ source: 'stale-kv-generation-collision' })],
    ]);
    const kv = {
      get: vi.fn(async (cacheKey: string) => kvValues.get(cacheKey) ?? null),
      put: vi.fn(async (cacheKey: string, value: string) => { kvValues.set(cacheKey, value); }),
    } as unknown as KVNamespace;

    await runInDataScope(scope, async () => {
      expect(await doCacheGet(undefined, key, 60, env)).toEqual({ source: 'upstash' });
      expect(await doCacheGet(kv, key, 60, { CACHE_BACKEND: 'cloudflare' })).toEqual({ source: 'kv' });
    });
    expect(kv.get).toHaveBeenCalledWith(`${key}:g1`, 'text');
    expect(kv.get).not.toHaveBeenCalledWith(`${key}:g5`, 'text');
  });

  it('does not abort immediately; the fixed positive timeout expires after 1,500 ms', async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    let requestSignal: AbortSignal | undefined;
    const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      requestSignal = init?.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        requestSignal?.addEventListener('abort', () => reject(new DOMException('private timeout detail', 'AbortError')), { once: true });
      });
    }) as typeof fetch;
    try {
      const pending = new UpstashRedisRestCache(URL, TOKEN, fetcher).ping();
      const timedOut = expect(pending).rejects.toMatchObject({ category: 'timeout' });
      expect(requestSignal).toBeDefined();
      await vi.advanceTimersByTimeAsync(0);
      expect(requestSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1_499);
      expect(requestSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(requestSignal?.aborted).toBe(true);
      await timedOut;
      expect(JSON.stringify(log.mock.calls)).toContain('request_timeout');
      expect(JSON.stringify(log.mock.calls)).not.toContain('private timeout detail');
    } finally {
      log.mockRestore();
      vi.useRealTimers();
    }
  });

  it('streams oversized REST bodies and cancels immediately after the byte limit is crossed', async () => {
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(2_100_001)); },
      cancel: cancelled,
    });
    const fetcher = vi.fn(async () => new Response(body));
    const client = new UpstashRedisRestCache(URL, TOKEN, fetcher as typeof fetch);

    await expect(client.get('too-large')).rejects.toThrow('upstash_cache_response_too_large');
    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  it('keeps the request timeout armed while an oversized response is being cancelled', async () => {
    let requestSignal: AbortSignal | undefined;
    let cancellationStarted = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(2_100_001)); },
      cancel() {
        cancellationStarted = true;
        return new Promise<void>((resolve) => {
          if (requestSignal?.aborted) resolve();
          else requestSignal?.addEventListener('abort', () => resolve(), { once: true });
        });
      },
    });
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestSignal = init?.signal as AbortSignal;
      return new Response(body);
    });
    const client = new UpstashRedisRestCache(URL, TOKEN, fetcher as typeof fetch);

    await expect(client.get('too-large-timeout')).rejects.toThrow();
    expect(cancellationStarted).toBe(true);
    expect(requestSignal?.aborted).toBe(true);
  }, 4_000);
});
