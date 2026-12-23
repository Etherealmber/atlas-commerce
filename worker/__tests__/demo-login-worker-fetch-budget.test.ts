import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { setup } from 'rivetkit';
import { setupTest } from 'rivetkit/test';
import { demoHub } from '../../services/rivet-actors/demo-hub.js';
import type { DemoHubActor, DemoRivetClient } from '../lib/demo/rivet';

const registry = setup({ use: { demoHub: demoHub as any } });

// Stop the managed local engine while this worker is still alive so the next
// test file does not find a lingering engine process or storage lock.
afterAll(async () => { await registry.shutdown(); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.doUnmock('../lib/demo/rivet');
});

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Count actor RPC method invocations without proxying the Rivet ActorHandle. */
function instrumentClient(client: DemoRivetClient, counts: Record<string, number>): DemoRivetClient {
  const methods = [
    'status', 'session', 'seeded', 'touch', 'query', 'batch', 'exec', 'ipQuota', 'health',
    'getLegacyCleanupCursor', 'setLegacyCleanupCursor',
  ] as const;
  const wrapActor = (actor: DemoHubActor): DemoHubActor => {
    const facade: Record<string, (...args: unknown[]) => unknown> = {};
    for (const method of methods) {
      facade[method] = (...args: unknown[]) => {
        counts[method] = (counts[method] || 0) + 1;
        return (actor as any)[method](...args);
      };
    }
    return facade as unknown as DemoHubActor;
  };
  return {
    demoHub: {
      getOrCreate: (key) => wrapActor(client.demoHub.getOrCreate(key)),
      get: (key) => wrapActor(client.demoHub.get(key)),
    },
  };
}

it('completes test/test login through the full Worker fetch path and Rivet SQLite adapter', async (ctx) => {
  const { client } = await setupTest(ctx, registry);
  const actorMethodCalls: Record<string, number> = {};
  const workerClient = instrumentClient(client as unknown as DemoRivetClient, actorMethodCalls);

  // Keep the real Worker gateway and Hono app; replace only Rivet's network
  // client with the in-process test actor so the request exercises the same
  // Worker fetch/middleware/route sequence deterministically. The fetch spy
  // counts request-time JS fetches, not Cloudflare's platform meter; this
  // pre-created fixture client also excludes its one-time metadata lookup.
  vi.doMock('../lib/demo/rivet', async () => {
    const actual = await vi.importActual<any>('../lib/demo/rivet');
    return { ...actual, createDemoRivetClient: () => workerClient };
  });
  const [{ default: worker }, { DemoD1 }] = await Promise.all([
    import('../index'),
    import('../lib/demo/demoD1'),
  ]);

  const queryCalls = vi.spyOn(DemoD1.prototype, 'queryOne');
  const batchCalls = vi.spyOn(DemoD1.prototype, 'batch');
  const execCalls = vi.spyOn(DemoD1.prototype, 'exec');
  const externalFetchUrls: string[] = [];
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const fetchCalls = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    externalFetchUrls.push(url);
    if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      return Response.json({ success: true });
    }
    return nativeFetch(input, init);
  });
  const pending: Promise<unknown>[] = [];
  const executionCtx = {
    waitUntil(promise: Promise<unknown>) { pending.push(Promise.resolve(promise)); },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  const fingerprint = `rivet-full-worker-${crypto.randomUUID()}`;
  const ip = `203.${Array.from(crypto.getRandomValues(new Uint8Array(3)), (byte) => (byte % 254) + 1).join('.')}`;
  const env = {
    JWT_SECRET: 'integration-test-only',
    ADMIN_PASSWORD: 'integration-test-only',
    RIVET_ENDPOINT: 'https://rivet.invalid',
    RIVET_TOKEN: 'integration-test-only',
    SEED_DEMO: 'true',
    TURNSTILE_SECRET_KEY: 'integration-test-only',
    TURNSTILE_SITE_KEY: 'integration-test-only',
  } as any;
  const request = new Request('https://stock.afmarbre.com/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': ip,
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
      'X-Device-Fingerprint': fingerprint,
    },
    body: JSON.stringify({ username: 'test', password: 'test', fingerprint, turnstile_token: 'valid-test-token' }),
  });

  const response = await worker.fetch(request, env, executionCtx);
  await Promise.allSettled(pending);
  const demoD1Calls = queryCalls.mock.calls.length + batchCalls.mock.calls.length + execCalls.mock.calls.length;
  const allSqlStatements = [
    ...queryCalls.mock.calls.map(([statement]) => String((statement as any).sql || '')),
    ...batchCalls.mock.calls.flatMap(([statements]) => (statements as any[]).map((statement) => String(statement.sql || ''))),
    ...execCalls.mock.calls.map(([sql]) => String(sql)),
  ];
  const apiLogStatements = allSqlStatements.filter((sql) => /\bapi_log\b/i.test(sql));
  const actorRpcCalls = Object.values(actorMethodCalls).reduce((sum, value) => sum + value, 0);
  const turnstileCalls = externalFetchUrls.filter((url) => url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify').length;
  console.info('[demo-login-full-worker]', JSON.stringify({ demoD1Calls, actorRpcCalls, fetchCalls: fetchCalls.mock.calls.length, turnstileCalls, apiLogStatements: apiLogStatements.length, actorMethodCalls }));

  expect(response.status).toBe(200);
  const body = await response.json() as Record<string, any>;
  expect(body).toMatchObject({
    success: true,
    needs_otp: false,
    trusted_device: true,
    username: 'test',
    demo: { active: true, minutes: 15 },
  });
  expect(String(body.token)).toMatch(/^atlasdemo\./);
  expect(actorMethodCalls.ipQuota).toBe(2);
  expect(actorMethodCalls.status).toBe(1);
  expect(actorMethodCalls.session).toBe(1);
  expect(actorMethodCalls.seeded).toBe(1);
  expect(actorRpcCalls).toBeGreaterThan(demoD1Calls);
  expect(turnstileCalls).toBe(1);
  expect(fetchCalls).toHaveBeenCalledTimes(actorRpcCalls + turnstileCalls);
  // Budget the full request's observed outbound fetches, not DemoD1 calls.
  // Leave room for the production client's one-time metadata lookup.
  expect(fetchCalls.mock.calls.length).toBeLessThanOrEqual(40);
  expect(apiLogStatements).toHaveLength(0);

  const fpHash = (await sha256Hex(`atlas-demo-fingerprint|fp:${fingerprint}`)).slice(0, 32);
  const actor: any = client.demoHub.getOrCreate([`demo:${fpHash}`]);
  expect(await actor.status()).toMatchObject({ ok: true, meta: { seeded: true } });
});
