import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createClient } from 'rivetkit/client';
import type { Env } from '../env';
import { registerRivetCounterRoutes } from '../routes/rivetCounter';
import { installUpstashRustProtocolForTest } from '../lib/upstashRustWasm';
import { upstashTestRustProtocol } from './fixtures/upstashRustProtocol';

const ENDPOINT = 'https://haytamhgghts02-api.onrivet.dev';
const TOKEN = 'test-only-rivet-token';

let restoreUpstashProtocol: (() => void) | undefined;
beforeEach(() => { restoreUpstashProtocol = installUpstashRustProtocolForTest(upstashTestRustProtocol); });
afterEach(() => { restoreUpstashProtocol?.(); restoreUpstashProtocol = undefined; vi.unstubAllGlobals(); });

type ProbeItem = { path: string; ciphertext: string; destination: 'r2' };
type FakeClient = {
  counter: {
    getOrCreate: (key: readonly string[]) => {
      getCount: () => Promise<number>;
      increment: (amount: number) => Promise<number>;
    };
  };
  journalBuffer: {
    getOrCreate: (key: readonly string[]) => {
      enqueueBatch: (payload: { items: ProbeItem[] }) => Promise<{ accepted: boolean; accepted_count?: number }>;
      nextBatch: (options: { limit: number }) => Promise<{ items: ProbeItem[] }>;
      acknowledge: (payload: { paths: string[] }) => Promise<{ acknowledged: boolean; removed_count?: number; pending_count?: number }>;
      status: () => Promise<{ pending_count: number }>;
    };
  };
  demoHub: {
    getOrCreate: (key: readonly string[]) => { health: () => Promise<{ ok: boolean }> };
  };
  restoreCoordinator: {
    getOrCreate: (key: readonly string[]) => { health: () => Promise<{ ok: boolean; schema?: number }> };
  };
  authQr: {
    getOrCreate: (key: readonly string[]) => { health: () => Promise<{ ok: boolean; schema?: number }> };
  };
  readCache: {
    getOrCreate: (key: readonly string[]) => { health: () => Promise<{ ok: boolean; schema?: number }> };
  };
};

function setup(options: { owner?: boolean; token?: string; count?: number; journalBusy?: boolean; journalReadFailure?: boolean; authQrFailure?: boolean; readCacheFailure?: boolean } = {}) {
  const calls: {
    endpoint?: string;
    token?: string;
    key?: readonly string[];
    amount?: number;
    journalKey?: readonly string[];
    demoHubKey?: readonly string[];
    restoreCoordinatorKey?: readonly string[];
    authQrKey?: readonly string[];
    readCacheKey?: readonly string[];
    journalItems: ProbeItem[];
    journalEnqueued: ProbeItem[];
    journalAckPaths: string[];
  } = { journalItems: [], journalEnqueued: [], journalAckPaths: [] };
  const owner = options.owner ?? true;
  const count = options.count ?? 7;
  if (options.journalBusy) calls.journalItems.push({ path: 'old-probe-item', ciphertext: 'old', destination: 'r2' });
  const createRivetClient = vi.fn((config: { endpoint: string; token: string }) => {
    calls.endpoint = config.endpoint;
    calls.token = config.token;
    const client: FakeClient = {
      counter: {
        getOrCreate: (key) => {
          calls.key = key;
          return {
            getCount: async () => count,
            increment: async (amount) => {
              calls.amount = amount;
              return count + amount;
            },
          };
        },
      },
      journalBuffer: {
        getOrCreate: (key) => {
          calls.journalKey = key;
          return {
            enqueueBatch: async ({ items }) => {
              calls.journalEnqueued.push(...items);
              calls.journalItems.push(...items);
              return { accepted: true, accepted_count: items.length };
            },
            nextBatch: async ({ limit }) => {
              if (options.journalReadFailure) throw new Error('test read failure');
              return { items: calls.journalItems.slice(0, limit) };
            },
            acknowledge: async ({ paths }) => {
              calls.journalAckPaths.push(...paths);
              const before = calls.journalItems.length;
              for (let index = calls.journalItems.length - 1; index >= 0; index -= 1) {
                if (paths.includes(calls.journalItems[index].path)) calls.journalItems.splice(index, 1);
              }
              return { acknowledged: true, removed_count: before - calls.journalItems.length, pending_count: calls.journalItems.length };
            },
            status: async () => ({ pending_count: calls.journalItems.length }),
          };
        },
      },
      demoHub: {
        getOrCreate: (key) => {
          calls.demoHubKey = key;
          return { health: async () => ({ ok: true }) };
        },
      },
      restoreCoordinator: {
        getOrCreate: (key) => {
          calls.restoreCoordinatorKey = key;
          return { health: async () => ({ ok: true, schema: 1 }) };
        },
      },
      authQr: {
        getOrCreate: (key) => {
          calls.authQrKey = key;
          return { health: async () => ({ ok: !options.authQrFailure, schema: 1 }) };
        },
      },
      readCache: {
        getOrCreate: (key) => {
          calls.readCacheKey = key;
          return { health: async () => ({ ok: !options.readCacheFailure, schema: 1 }) };
        },
      },
    };
    return client;
  });
  const app = new Hono<{ Bindings: Env }>();
  registerRivetCounterRoutes(app, {
    requireOwner: () => owner
      ? { ok: true, username: 'owner' }
      : { ok: false, response: Response.json({ success: false, code: 'OWNER_ONLY' }, { status: 403 }) },
    createRivetClient,
  });
  const env = {
    RIVET_ENDPOINT: ENDPOINT,
    RIVET_TOKEN: options.token ?? TOKEN,
  } as Env;
  return { app, calls, createRivetClient, env };
}

const localRivetEndpoint = process.env.RIVET_LOCAL_ENDPOINT;
const localRivetIntegrationTest = localRivetEndpoint ? it : it.skip;

describe('Rivet Actor bridge and JournalBuffer smoke probe', () => {
  it('requires owner access before any provider-health probe', async () => {
    const h = setup({ owner: false });
    const fetcher = vi.fn(async () => Response.json({ result: 'PONG' }));
    vi.stubGlobal('fetch', fetcher);
    Object.assign(h.env, {
      CACHE_BACKEND: 'upstash',
      UPSTASH_REDIS_REST_URL: 'https://atlas-cache-test.upstash.io',
      UPSTASH_REDIS_REST_TOKEN: 'test-only-upstash-secret',
    });

    const response = await h.app.request('/api/admin/providers-health', {}, h.env);
    expect(response.status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
    expect(h.createRivetClient).not.toHaveBeenCalled();
  });

  it('includes the Rivet-backed business demo in read-only provider health', async () => {
    const h = setup();
    const response = await h.app.request('/api/admin/providers-health', {}, h.env);
    expect(response.status).toBe(200);
    const result = await response.json() as any;
    expect(result.data.rivet.status).toBe('connected');
    expect(result.data.rivet.actors.demoHub).toMatchObject({ status: 'healthy', read_rpc: 'pass' });
    expect(result.data.rivet.actors.restoreCoordinator).toMatchObject({ status: 'healthy', read_rpc: 'pass', schema: 1 });
    expect(result.data.rivet.actors.authQr).toMatchObject({ status: 'healthy', read_rpc: 'pass', schema: 1 });
    expect(result.data.rivet.actors.readCache).toMatchObject({ status: 'healthy', read_rpc: 'pass', schema: 1 });
    expect(result.data.rivet.read_cache_selected).toBe(false);
    expect(h.calls.demoHubKey).toEqual(['provider-health']);
    expect(h.calls.restoreCoordinatorKey).toEqual(['atlas-restore-coordinator-v1']);
    expect(h.calls.authQrKey).toEqual(['atlas-auth-qr-v1']);
    expect(h.calls.readCacheKey).toEqual(['atlas-read-cache-v1']);
  });

  it('marks the Rivet cluster partial when the readCache actor is unavailable and reports its selection', async () => {
    const h = setup({ readCacheFailure: true });
    Object.assign(h.env, { RIVET_READ_CACHE_BACKEND: 'rivet' });
    const response = await h.app.request('/api/admin/providers-health', {}, h.env);
    expect(response.status).toBe(200);
    const result = await response.json() as any;
    expect(result.data.rivet.status).toBe('partial');
    expect(result.data.rivet.actors.readCache).toMatchObject({ status: 'unavailable' });
    expect(result.data.rivet.read_cache_selected).toBe(true);
    expect(h.calls.readCacheKey).toEqual(['atlas-read-cache-v1']);
  });

  it('marks the Rivet cluster partial when the auth QR actor is unavailable', async () => {
    const h = setup({ authQrFailure: true });
    const response = await h.app.request('/api/admin/providers-health', {}, h.env);
    expect(response.status).toBe(200);
    const result = await response.json() as any;
    expect(result.data.rivet.status).toBe('partial');
    expect(result.data.rivet.actors.authQr).toMatchObject({ status: 'unavailable' });
  });

  it('reports Upstash only after a real REST PING and never returns its token', async () => {
    const h = setup();
    const upstashToken = 'test-only-upstash-secret';
    const upstashReadOnlyToken = 'test-only-upstash-readonly-secret';
    Object.assign(h.env, {
      CACHE_BACKEND: 'upstash',
      UPSTASH_REDIS_REST_URL: ' \nhttps://atlas-cache-test.upstash.io\r\n',
      UPSTASH_REDIS_REST_TOKEN: ` ${upstashToken}\n`,
      UPSTASH_REDIS_REST_READONLY_TOKEN: `\t${upstashReadOnlyToken} \r\n`,
    });
    const probedTokens: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://atlas-cache-test.upstash.io');
      expect(init?.method).toBe('POST');
      expect(init?.redirect).toBe('manual');
      const authorization = new Headers(init?.headers).get('authorization');
      expect(authorization).toMatch(/^Bearer /);
      probedTokens.push(authorization!.slice('Bearer '.length));
      expect(JSON.parse(String(init?.body))).toEqual(['PING']);
      return Response.json({ result: 'PONG' });
    });
    vi.stubGlobal('fetch', fetcher);

    const response = await h.app.request('/api/admin/providers-health', {}, h.env);
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.data.upstash).toMatchObject({
      selected: true,
      configured: true,
      connected: true,
      status: 'connected',
      credential_source: 'worker_env',
      readTokenMode: 'readonly',
      diagnostic: { stage: null, httpStatus: 200, credentialSource: 'worker_env', reason: null },
      probes: {
        read_write: { configured: true, attempted: true, connected: true, status: 'connected' },
        read_only: { configured: true, attempted: true, connected: true, status: 'connected' },
      },
    });
    expect(body.data.cache).toEqual({
      backend: 'upstash', wasmReady: false, scope: 'worker_isolate',
      hits: 0, misses: 0, errors: 0, writes: 0, write_errors: 0, skipped_writes: 0,
      last_failure: null,
    });
    expect(probedTokens).toEqual(expect.arrayContaining([upstashToken, upstashReadOnlyToken]));
    expect(JSON.stringify(body)).not.toContain(upstashToken);
    expect(JSON.stringify(body)).not.toContain(upstashReadOnlyToken);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('lets the provider-health PING reach fetch through the TypeScript/JSON fallback', async () => {
    const h = setup();
    const token = 'test-only-upstash-json-fallback';
    Object.assign(h.env, {
      CACHE_BACKEND: 'upstash',
      UPSTASH_REDIS_REST_URL: 'https://atlas-cache-test.upstash.io',
      UPSTASH_REDIS_REST_TOKEN: token,
    });
    const restore = installUpstashRustProtocolForTest(null);
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual(['PING']);
      return Response.json({ result: 'PONG' });
    });
    vi.stubGlobal('fetch', fetcher);
    try {
      const response = await h.app.request('/api/admin/providers-health', {}, h.env);
      const body = await response.json() as any;
      expect(response.status).toBe(200);
      expect(body.data.upstash).toMatchObject({
        connected: true,
        probes: { read_write: { attempted: true, connected: true } },
      });
      expect(body.data.cache).toMatchObject({ backend: 'upstash', wasmReady: false });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(body)).not.toContain(token);
    } finally {
      restore();
    }
  });

  it('returns a sanitized failure category when Upstash rejects its credential', async () => {
    const h = setup();
    const upstashToken = 'test-only-upstash-secret';
    Object.assign(h.env, {
      CACHE_BACKEND: 'upstash',
      UPSTASH_REDIS_REST_URL: 'https://atlas-cache-test.upstash.io',
      UPSTASH_REDIS_REST_TOKEN: upstashToken,
    });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: `invalid token ${upstashToken}` }, { status: 401 })));

    const response = await h.app.request('/api/admin/providers-health', {}, h.env);
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.data.upstash).toMatchObject({
      configured: true,
      connected: false,
      status: 'auth_rejected',
      failure_category: 'auth_rejected',
      readTokenMode: 'fallback_rw',
      diagnostic: {
        stage: 'upstash_http',
        httpStatus: 401,
        credentialSource: 'worker_env',
        reason: 'auth_rejected',
      },
      probes: {
        read_write: {
          configured: true, attempted: true, connected: false, status: 'auth_rejected',
          diagnostic: { httpStatus: 401, reason: 'auth_rejected' },
        },
        read_only: {
          configured: true, attempted: true, connected: false, status: 'auth_rejected',
          diagnostic: { httpStatus: 401, reason: 'auth_rejected' },
        },
      },
    });
    expect(JSON.stringify(body)).not.toContain(upstashToken);
  });

  it('does not mistake a healthy read-only token for a usable read/write cache credential', async () => {
    const h = setup();
    const readOnlyToken = 'test-only-upstash-readonly-secret';
    Object.assign(h.env, {
      CACHE_BACKEND: 'upstash',
      UPSTASH_REDIS_REST_URL: 'https://atlas-cache-test.upstash.io',
      UPSTASH_REDIS_REST_READONLY_TOKEN: readOnlyToken,
    });
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${readOnlyToken}`);
      return Response.json({ result: 'PONG' });
    });
    vi.stubGlobal('fetch', fetcher);

    const response = await h.app.request('/api/admin/providers-health', {}, h.env);
    const body = await response.json() as any;
    expect(body.data.upstash).toMatchObject({
      configured: false,
      connected: false,
      status: 'not_configured',
      failure_category: null,
      readTokenMode: 'readonly',
      probes: {
        read_write: { configured: false, attempted: false, connected: null, diagnostic: { reason: 'token_missing' } },
        read_only: { configured: true, attempted: true, connected: true, status: 'connected' },
      },
    });
    expect(JSON.stringify(body)).not.toContain(readOnlyToken);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('falls back to the trimmed read/write token for the read probe when the read-only binding is blank', async () => {
    const h = setup();
    const readWriteToken = 'test-only-upstash-rw-fallback';
    Object.assign(h.env, {
      CACHE_BACKEND: 'upstash',
      UPSTASH_REDIS_REST_URL: ' \nhttps://atlas-cache-test.upstash.io\t',
      UPSTASH_REDIS_REST_TOKEN: ` ${readWriteToken}\r\n `,
      UPSTASH_REDIS_REST_READONLY_TOKEN: ' \n\t ',
    });
    const probedTokens: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://atlas-cache-test.upstash.io');
      const authorization = new Headers(init?.headers).get('authorization');
      expect(authorization).toBe(`Bearer ${readWriteToken}`);
      probedTokens.push(authorization!.slice('Bearer '.length));
      expect(JSON.parse(String(init?.body))).toEqual(['PING']);
      return Response.json({ result: 'PONG' });
    });
    vi.stubGlobal('fetch', fetcher);

    const response = await h.app.request('/api/admin/providers-health', {}, h.env);
    const body = await response.json() as any;
    expect(body.data.upstash).toMatchObject({
      configured: true,
      connected: true,
      status: 'connected',
      readTokenMode: 'fallback_rw',
      probes: {
        read_write: { attempted: true, connected: true, status: 'connected' },
        read_only: { configured: true, attempted: true, connected: true, status: 'connected' },
      },
    });
    expect(probedTokens).toEqual([readWriteToken]);
    expect(JSON.stringify(body)).not.toContain(readWriteToken);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reports a fetch rejection stage without returning the exception text', async () => {
    const h = setup();
    const upstashToken = 'test-only-upstash-secret';
    Object.assign(h.env, {
      CACHE_BACKEND: 'upstash',
      UPSTASH_REDIS_REST_URL: 'https://atlas-cache-test.upstash.io',
      UPSTASH_REDIS_REST_TOKEN: upstashToken,
    });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError(`failed to reach ${upstashToken}`); }));

    const response = await h.app.request('/api/admin/providers-health', {}, h.env);
    const body = await response.json() as any;
    expect(body.data.upstash).toMatchObject({
      configured: true,
      connected: false,
      status: 'network_error',
      failure_category: 'network_error',
      diagnostic: {
        stage: 'fetch', httpStatus: null, credentialSource: 'worker_env', reason: 'fetch_rejected',
      },
    });
    expect(body.data.upstash.latency_ms).toEqual(expect.any(Number));
    expect(body.data.upstash.diagnostic).not.toHaveProperty('fetchMessage');
    expect(JSON.stringify(body)).not.toContain(upstashToken);
  });

  it('serializes a recognized transport cause as a safe Upstash diagnostic', async () => {
    const h = setup();
    const upstashUrl = 'https://atlas-cache-test.upstash.io';
    const upstashToken = 'test-only-upstash-secret';
    Object.assign(h.env, {
      CACHE_BACKEND: 'upstash',
      UPSTASH_REDIS_REST_URL: upstashUrl,
      UPSTASH_REDIS_REST_TOKEN: upstashToken,
    });
    const transportError = new TypeError(`connect failed for ${upstashToken} at ${upstashUrl}`);
    Object.defineProperty(transportError, 'cause', {
      value: Object.assign(new Error(`ECONNREFUSED ${upstashToken} ${upstashUrl}`), { code: 'ECONNREFUSED' }),
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      vi.stubGlobal('fetch', vi.fn(async () => { throw transportError; }));

      const response = await h.app.request('/api/admin/providers-health', {}, h.env);
      const body = await response.json() as any;
      const safeDiagnostic = {
        stage: 'fetch', httpStatus: null, credentialSource: 'worker_env',
        reason: 'connection_refused', errorName: 'TypeError',
      };
      expect(body.data.upstash).toMatchObject({
        connected: false,
        status: 'network_error',
        failure_category: 'network_error',
        diagnostic: safeDiagnostic,
        probes: {
          read_write: { diagnostic: safeDiagnostic },
          read_only: { diagnostic: safeDiagnostic },
        },
      });
      const serialized = JSON.stringify(body);
      for (const privateValue of [upstashToken, upstashUrl, 'ECONNREFUSED']) {
        expect(serialized).not.toContain(privateValue);
      }
      expect(log.mock.calls).toEqual([
        ['[upstash-cache] REST fetch failed', { errorName: 'TypeError', classification: 'connection_refused' }],
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it('reports invalid token header characters without sending either credential', async () => {
    const h = setup();
    const readWriteToken = 'rw\nsecret';
    const readOnlyToken = 'ro secret';
    Object.assign(h.env, {
      CACHE_BACKEND: 'upstash',
      UPSTASH_REDIS_REST_URL: 'https://atlas-cache-test.upstash.io',
      UPSTASH_REDIS_REST_TOKEN: readWriteToken,
      UPSTASH_REDIS_REST_READONLY_TOKEN: readOnlyToken,
    });
    const fetcher = vi.fn(async () => Response.json({ result: 'PONG' }));
    vi.stubGlobal('fetch', fetcher);

    const response = await h.app.request('/api/admin/providers-health', {}, h.env);
    const body = await response.json() as any;
    expect(body.data.upstash).toMatchObject({
      configured: false,
      status: 'not_configured',
      probes: {
        read_write: {
          configured: false, attempted: false,
          diagnostic: {
            stage: 'configuration', reason: 'invalid_token_header_chars',
            tokenByteLength: 9, invalidCharacterPosition: 2,
          },
        },
        read_only: {
          configured: false, attempted: false,
          diagnostic: {
            stage: 'configuration', reason: 'invalid_token_header_chars',
            tokenByteLength: 9, invalidCharacterPosition: 2,
          },
        },
      },
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toContain('secret');
    expect(JSON.stringify(body)).not.toContain('ro secret');
  });

  it('requires the owner before creating an SDK client', async () => {
    const h = setup({ owner: false });
    const response = await h.app.request('/api/admin/rivet/counter', {}, h.env);
    expect(response.status).toBe(403);
    expect(h.createRivetClient).not.toHaveBeenCalled();
  });

  it('reads the fixed demo Actor through the RivetKit client', async () => {
    const h = setup();
    const response = await h.app.request('/api/admin/rivet/counter', {}, h.env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { key: 'atlas-demo', count: 7 } });
    expect(h.calls).toMatchObject({ endpoint: ENDPOINT, token: TOKEN, key: ['atlas-demo'] });
  });

  it('requires the owner before opening the JournalBuffer probe Actor', async () => {
    const h = setup({ owner: false });
    const response = await h.app.request('/api/admin/rivet/journal-buffer/probe', { method: 'POST' }, h.env);
    expect(response.status).toBe(403);
    expect(h.createRivetClient).not.toHaveBeenCalled();
  });

  it('round-trips one synthetic encrypted envelope through the isolated JournalBuffer Actor', async () => {
    const h = setup();
    const response = await h.app.request('/api/admin/rivet/journal-buffer/probe', { method: 'POST' }, h.env);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toEqual({
      success: true,
      data: {
        key: 'settings-probe',
        enqueued: 1,
        read: 1,
        acknowledged: 1,
        pending_count: 0,
        sink_delivery_tested: false,
      },
    });
    expect(h.calls).toMatchObject({ endpoint: ENDPOINT, token: TOKEN, journalKey: ['settings-probe'], journalAckPaths: [expect.any(String)] });
    expect(h.calls.journalEnqueued).toHaveLength(1);
    expect(h.calls.journalItems).toHaveLength(0);
    const [item] = h.calls.journalEnqueued;
    expect(item.path).toMatch(/^api-journal\/v1\/\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f-]{36}\.journal$/);
    expect(String.fromCharCode(...Uint8Array.from(atob(item.ciphertext), (char) => char.charCodeAt(0)).slice(0, 4))).toBe('AJR1');
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it('refuses to probe if the isolated JournalBuffer already contains pending items', async () => {
    const h = setup({ journalBusy: true });
    const response = await h.app.request('/api/admin/rivet/journal-buffer/probe', { method: 'POST' }, h.env);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ success: false, code: 'RIVET_JOURNAL_PROBE_NOT_EMPTY' });
    expect(h.calls.journalEnqueued).toHaveLength(0);
    expect(h.calls.journalAckPaths).toHaveLength(0);
  });

  it('attempts to remove its synthetic item if a JournalBuffer readback fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = setup({ journalReadFailure: true });
    try {
      const response = await h.app.request('/api/admin/rivet/journal-buffer/probe', { method: 'POST' }, h.env);
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ success: false, code: 'RIVET_JOURNAL_PROBE_FAILED' });
      expect(h.calls.journalItems).toHaveLength(0);
      expect(h.calls.journalAckPaths).toEqual([h.calls.journalEnqueued[0]?.path]);
      expect(log.mock.calls).toEqual([['rivet_journal_probe_failed']]);
    } finally {
      log.mockRestore();
    }
  });

  it('increments only a bounded positive integer and never returns the token', async () => {
    const h = setup();
    const response = await h.app.request('/api/admin/rivet/counter/increment', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 3 }),
    }, h.env);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toEqual({ success: true, data: { key: 'atlas-demo', count: 10 } });
    expect(h.calls.amount).toBe(3);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it.each([0, -1, 1.5, 1001, '2'])('rejects invalid increment amount %s before calling Rivet', async (amount) => {
    const h = setup();
    const response = await h.app.request('/api/admin/rivet/counter/increment', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount }),
    }, h.env);
    expect(response.status).toBe(400);
    expect(h.createRivetClient).not.toHaveBeenCalled();
  });

  it('fails closed when the server-side Rivet token is absent', async () => {
    const h = setup({ token: '' });
    const response = await h.app.request('/api/admin/rivet/counter', {}, h.env);
    expect(response.status).toBe(503);
    expect(h.createRivetClient).not.toHaveBeenCalled();
  });

  it('rejects an endpoint override outside the requested cluster', async () => {
    const h = setup();
    const response = await h.app.request('/api/admin/rivet/counter', {}, {
      ...h.env,
      RIVET_ENDPOINT: 'https://example.invalid',
    } as Env);
    expect(response.status).toBe(503);
    expect(h.createRivetClient).not.toHaveBeenCalled();
  });

  localRivetIntegrationTest('uses the real local Actor through the owner-only Worker routes', async () => {
    let owner = false;
    const createRivetClient = vi.fn((config: { endpoint: string; token: string }) => {
      expect(config).toEqual({ endpoint: ENDPOINT, token: TOKEN });
      // The test seam redirects the otherwise pinned production endpoint to
      // the local Engine. The local Actor receives no cluster credentials.
      return createClient({ endpoint: localRivetEndpoint! }) as unknown as FakeClient;
    });
    const app = new Hono<{ Bindings: Env }>();
    registerRivetCounterRoutes(app, {
      requireOwner: () => owner
        ? { ok: true, username: 'owner' }
        : { ok: false, response: Response.json({ success: false, code: 'OWNER_ONLY' }, { status: 403 }) },
      createRivetClient,
    });
    const env = { RIVET_ENDPOINT: ENDPOINT, RIVET_TOKEN: TOKEN } as Env;

    const denied = await app.request('/api/admin/rivet/counter', {}, env);
    expect(denied.status).toBe(403);
    expect(createRivetClient).not.toHaveBeenCalled();

    owner = true;
    const beforeResponse = await app.request('/api/admin/rivet/counter', {}, env);
    expect(beforeResponse.status).toBe(200);
    const before = await beforeResponse.json() as { data: { key: string; count: number } };
    expect(before.data.key).toBe('atlas-demo');

    const incrementResponse = await app.request('/api/admin/rivet/counter/increment', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 4 }),
    }, env);
    expect(incrementResponse.status).toBe(200);
    const incremented = await incrementResponse.json() as { data: { key: string; count: number } };
    expect(incremented).toEqual({ data: { key: 'atlas-demo', count: before.data.count + 4 }, success: true });
    expect(JSON.stringify(incremented)).not.toContain(TOKEN);

    const afterResponse = await app.request('/api/admin/rivet/counter', {}, env);
    expect(afterResponse.status).toBe(200);
    const after = await afterResponse.json() as { data: { key: string; count: number } };
    expect(after.data).toEqual(incremented.data);

    const journalProbeResponse = await app.request('/api/admin/rivet/journal-buffer/probe', { method: 'POST' }, env);
    expect(journalProbeResponse.status).toBe(200);
    expect(await journalProbeResponse.json()).toMatchObject({
      success: true,
      data: { key: 'settings-probe', enqueued: 1, read: 1, acknowledged: 1, pending_count: 0, sink_delivery_tested: false },
    });
    expect(createRivetClient).toHaveBeenCalledTimes(4);
  });
});
