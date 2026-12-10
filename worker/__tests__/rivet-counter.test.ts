import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createClient } from 'rivetkit/client';
import type { Env } from '../env';
import { registerRivetCounterRoutes } from '../routes/rivetCounter';

const ENDPOINT = 'https://haytamhgghts02-api.onrivet.dev';
const TOKEN = 'test-only-rivet-token';

type FakeClient = {
  counter: {
    getOrCreate: (key: readonly string[]) => {
      getCount: () => Promise<number>;
      increment: (amount: number) => Promise<number>;
    };
  };
};

function setup(options: { owner?: boolean; token?: string; count?: number } = {}) {
  const calls: { endpoint?: string; token?: string; key?: readonly string[]; amount?: number } = {};
  const owner = options.owner ?? true;
  const count = options.count ?? 7;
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

describe('Rivet counter bridge', () => {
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
    expect(createRivetClient).toHaveBeenCalledTimes(3);
  });
});
