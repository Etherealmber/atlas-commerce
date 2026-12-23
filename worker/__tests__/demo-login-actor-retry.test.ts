import { expect, it, vi } from 'vitest';
import { handleDemoRequest } from '../lib/demo/gateway';
import type { DemoHubActor, DemoRivetClient } from '../lib/demo/rivet';

const ACTOR_STOPPED = 'Actor stopped before accepting the request.';

function fakeClient(status: () => Promise<unknown>, onHealth?: () => Promise<unknown>): DemoRivetClient {
  const actor: DemoHubActor = {
    status,
    session: async () => ({
      ok: true,
      state: 'new',
      gen: 1,
      started_at: Date.now(),
      expires_at: Date.now() + 15 * 60_000,
      seeded: true,
    }),
    seeded: async () => ({ ok: true }),
    touch: async () => ({ ok: true }),
    query: async () => ({ ok: true }),
    batch: async () => ({ ok: true }),
    exec: async () => ({ ok: true }),
    ipQuota: async () => ({ ok: true, count: 1 }),
    health: async () => (onHealth ? onHealth() : ({ ok: true })),
    getLegacyCleanupCursor: async () => ({ cursor: null }),
    setLegacyCleanupCursor: async () => ({ ok: true }),
  };
  return {
    demoHub: {
      getOrCreate: () => actor,
      get: () => actor,
    },
  };
}

function loginRequest(turnstileToken = 'valid-test-token'): Request {
  return new Request('https://stock.afmarbre.com/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10', 'X-Atlas-Client': 'web' },
    body: JSON.stringify({ username: 'test', password: 'test', fingerprint: 'demo-actor-retry-test', client: 'web', turnstile_token: turnstileToken }),
  });
}

function fakeApp() {
  return async () => Response.json({ success: true, token: 'inner-session-token' });
}

const env = { RIVET_TOKEN: 'test-only', JWT_SECRET: 'test-only' } as any;

it('keeps missing Rivet configuration responses generic and avoids creating an actor', async () => {
  const unconfiguredEnv = { JWT_SECRET: 'test-only' } as any;
  const createClient = vi.fn(() => fakeClient(async () => ({ ok: true, meta: null })));
  const config = await handleDemoRequest(
    new Request('https://stock.afmarbre.com/api/demo/config'),
    unconfiguredEnv,
    {} as ExecutionContext,
    fakeApp(),
    async () => ({ ok: true }),
  );
  expect(await config!.json()).toMatchObject({ success: true, data: { enabled: false } });

  const response = await handleDemoRequest(
    loginRequest(), unconfiguredEnv, {} as ExecutionContext, fakeApp(), async () => ({ ok: true }), undefined, createClient,
  );
  expect(response?.status).toBe(503);
  expect(await response!.json()).toEqual({
    success: false,
    code: 'DEMO_UNAVAILABLE',
    error: 'Le mode démo est indisponible sur ce déploiement.',
  });
  expect(createClient).not.toHaveBeenCalled();
});

it('retries a Rivet actor stop before acceptance and completes demo login', async () => {
  let statusCalls = 0;
  const client = fakeClient(async () => {
    statusCalls++;
    if (statusCalls === 1) throw new Error(ACTOR_STOPPED);
    return { ok: true, meta: null };
  });
  const response = await handleDemoRequest(
    loginRequest(), env, {} as ExecutionContext, fakeApp(), async () => ({ ok: true }), undefined,
    () => client,
  );

  expect(response?.status).toBe(200);
  expect(statusCalls).toBe(2);
  expect(await response!.json()).toMatchObject({ success: true, demo: { active: true }, token: expect.stringMatching(/^atlasdemo\./) });
});

it('returns a safe retryable response when the demo actor remains stopped', async () => {
  let statusCalls = 0;
  const client = fakeClient(async () => {
    statusCalls++;
    throw new Error(ACTOR_STOPPED);
  });
  const response = await handleDemoRequest(
    loginRequest(), env, {} as ExecutionContext, fakeApp(), async () => ({ ok: true }), undefined,
    () => client,
  );
  const body = await response!.json() as Record<string, unknown>;

  expect(response?.status).toBe(503);
  expect(statusCalls).toBe(4);
  expect(body).toMatchObject({ success: false, code: 'DEMO_UNAVAILABLE', retryable: true, retry_token: expect.any(String) });
  expect(String(body.error)).not.toContain(ACTOR_STOPPED);
});

it('retries a scaling-down actor with a lightweight wake ping and keeps the retry proof reusable', async () => {
  let statusCalls = 0;
  let healthCalls = 0;
  const client = fakeClient(async () => {
    statusCalls++;
    if (statusCalls === 1) return { ok: false, error: 'Actor is scaling down.' };
    return { ok: true, meta: null };
  }, async () => {
    healthCalls++;
    return { ok: true };
  });
  const warmup = await handleDemoRequest(
    loginRequest(), env, {} as ExecutionContext, fakeApp(), async () => ({ ok: true }), undefined,
    () => fakeClient(async () => ({ ok: false, error: 'Actor is scaling down.' }), async () => {
      healthCalls++;
      return { ok: true };
    }),
  );
  const warmBody = await warmup!.json() as { retry_token: string };
  expect(warmup?.status).toBe(503);
  expect(healthCalls).toBe(3);

  const verifyTurnstile = vi.fn(async () => ({ ok: false, error: 'must not be called' }));
  const retried = await handleDemoRequest(
    new Request('https://stock.afmarbre.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10', 'X-Atlas-Client': 'web' },
      body: JSON.stringify({ username: 'test', password: 'test', fingerprint: 'demo-actor-retry-test', client: 'web', turnstile_token: '', demo_retry_token: warmBody.retry_token }),
    }),
    env, {} as ExecutionContext, fakeApp(), verifyTurnstile, undefined,
    () => client,
  );
  expect(retried?.status).toBe(200);
  expect(statusCalls).toBe(2);
  expect(healthCalls).toBe(4);
  expect(verifyTurnstile).not.toHaveBeenCalled();
});

it('keeps the retry token valid for a long cold start and logs safe failure reasons', async () => {
  const secret = 'jwt-secret-value';
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  let statusCalls = 0;
  const failingClient = fakeClient(async () => {
    statusCalls++;
    throw new Error('Actor is stopping.');
  });
  try {
    const response = await handleDemoRequest(
      loginRequest(), { ...env, JWT_SECRET: secret }, {} as ExecutionContext, fakeApp(), async () => ({ ok: true }), undefined,
      () => failingClient,
    );
    const body = await response!.json() as { retry_token: string };
    const exp = Number(body.retry_token.split('.')[0]);
    expect(response?.status).toBe(503);
    expect(statusCalls).toBe(4);
    expect(exp).toBeGreaterThan(Date.now() + 90_000);
    const serialized = JSON.stringify(log.mock.calls);
    expect(serialized).toContain('Actor is stopping.');
    expect(serialized).not.toContain(secret);
  } finally {
    log.mockRestore();
  }
});

it('keeps a retry token when an unexpected gateway failure is caught and logs the exact safe reason', async () => {
  const secret = 'super-secret-jwt';
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const explodingApp = async () => { throw new Error(`seed failed with ${secret}`); };
  try {
    const response = await handleDemoRequest(
      loginRequest(), { ...env, JWT_SECRET: secret }, {} as ExecutionContext, explodingApp, async () => ({ ok: true }), undefined,
      () => fakeClient(async () => ({ ok: true, meta: null })),
    );
    const body = await response!.json() as { retryable?: boolean; retry_token?: string; code?: string };
    expect(response?.status).toBe(503);
    expect(body).toMatchObject({ success: false, code: 'DEMO_UNAVAILABLE', retryable: true, retry_token: expect.any(String) });
    const serialized = JSON.stringify(log.mock.calls);
    expect(serialized).toContain('demo_login_unavailable');
    expect(serialized).toContain('seed failed');
    expect(serialized).not.toContain(secret);
  } finally {
    log.mockRestore();
  }
});

it('keeps browser Turnstile mandatory before any demo actor is contacted', async () => {
  const createClient = vi.fn(() => fakeClient(async () => ({ ok: true, meta: null })));
  const verifyTurnstile = vi.fn(async (_env: unknown, token: string) => token ? { ok: true } : { ok: false, error: 'Challenge requis.' });
  const response = await handleDemoRequest(
    loginRequest(''), env, {} as ExecutionContext, fakeApp(), verifyTurnstile, undefined, createClient,
  );
  const body = await response!.json() as Record<string, unknown>;

  expect(response?.status).toBe(403);
  expect(body).toMatchObject({ success: false, code: 'TURNSTILE_FAILED' });
  expect(createClient).not.toHaveBeenCalled();
});
