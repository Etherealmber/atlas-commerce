import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { probeAgentStorage } from '../lib/agentStorageProbe';
import { registerAssistRoutes } from '../routes/assist';
const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(42)));
const env: any = { AGENT_HISTORY_ENCRYPTION_KEY: key, SUPABASE_JOURNAL_URL: 'https://project.supabase.co', SUPABASE_JOURNAL_SECRET_KEY: 'sb_secret_test' };
afterEach(() => vi.unstubAllGlobals());

it('self-tests the key and performs only an isolated read-only RPC', async () => {
  const fetcher = vi.fn(async (url: any, init: any) => {
    if (String(url).endsWith('/atlas_agent_get')) { expect(JSON.parse(init.body)).toMatchObject({ p_thread: 'probe' }); return Response.json(null); }
    expect(String(url)).toBe('https://project.supabase.co/rest/v1/rpc/atlas_agent_list');
    expect(JSON.parse(init.body)).toMatchObject({ p_limit: 20 }); return Response.json([]);
  }) as any;
  expect(await probeAgentStorage(env, fetcher)).toEqual({ key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'pass' });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(await probeAgentStorage({ ...env, AGENT_HISTORY_ENCRYPTION_KEY: 'invalid' }, fetcher)).toEqual({ key_self_test: 'fail', read_rpc: 'not_checked' });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(await probeAgentStorage(env, (async () => new Response('secret upstream error', { status: 500 })) as any)).toEqual({ key_self_test: 'pass', read_rpc: 'fail', read_error: 'upstream' });
});

it('requires a valid session and owner gate, and excludes demo without exposing secrets', async () => {
  const fetcher = vi.fn(async (url: string) => Response.json(url.endsWith('atlas_agent_get') ? null : [])); vi.stubGlobal('fetch', fetcher);
  let auth = 'ok'; let allowed = true;
  const app = new Hono<any>(); registerAssistRoutes(app, { authFailReason: async () => auth, clientIp: () => 'test', requireOwner: (c: any) => allowed ? { ok: true, username: 'alice' } : { ok: false, response: c.json({ success: false }, 403) } } as any);
  const request = (bindings: any = env) => app.request('/api/admin/agent-storage-probe', { method: 'POST' }, bindings);
  auth = 'invalid'; expect((await request()).status).toBe(401); expect(fetcher).not.toHaveBeenCalled();
  auth = 'ok'; allowed = false; expect((await request()).status).toBe(403); expect(fetcher).not.toHaveBeenCalled();
  allowed = true; expect((await request({ ...env, ATLAS_DEMO: '1' })).status).toBe(403); expect(fetcher).not.toHaveBeenCalled();
  const res = await request(); const body = await res.json() as any;
  expect(res.status).toBe(200); expect(res.headers.get('cache-control')).toContain('no-store');
  expect(body.data).toEqual({ key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'pass', selected_storage: 'r2', contract_verified: false, supabase_advertised: false, storage_mode_changed: false, write_test_performed: false });
  expect(JSON.stringify(body)).not.toContain(key); expect(JSON.stringify(body)).not.toContain('sb_secret_test');
});


it.each([
  ['configuration', { ...env, SUPABASE_JOURNAL_URL: 'https://invalid.example' }, async () => Response.json(null)],
  ['access_denied', env, async () => new Response('secret details', { status: 403 })],
  ['endpoint_unavailable', env, async () => new Response('secret details', { status: 404 })],
  ['upstream', env, async () => new Response('secret details', { status: 503 })],
  ['network', env, async () => { throw new Error('secret network details'); }],
  ['invalid_response', env, async () => new Response('not json')],
])('returns a safe %s diagnostic without upstream details', async (reason, bindings, fetcher) => {
  const result = await probeAgentStorage(bindings, fetcher as typeof fetch);
  expect(result).toEqual({ key_self_test: 'pass', read_rpc: 'fail', read_error: reason });
  expect(JSON.stringify(result)).not.toContain('secret');
});

it('exposes only a bounded failure category to the owner, not upstream details', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('private upstream response', { status: 403 })));
  const app = new Hono<any>();
  registerAssistRoutes(app, { authFailReason: async () => 'ok', clientIp: () => 'test', requireOwner: () => ({ ok: true, username: 'alice' }) } as any);
  const response = await app.request('/api/admin/agent-storage-probe', { method: 'POST' }, env);
  const body = await response.json() as any;
  expect(body.data).toMatchObject({ read_rpc: 'fail', read_error: 'access_denied', write_test_performed: false });
  expect(JSON.stringify(body)).not.toContain('private upstream response');
  expect(JSON.stringify(body)).not.toContain('sb_secret_test');
});

it('separately reports a list RPC failure after a successful get without revealing response bodies', async () => {
  const fetcher = vi.fn(async (url: string) => url.endsWith('atlas_agent_get') ? Response.json(null) : new Response('private response', { status: 403 }));
  const result = await probeAgentStorage(env, fetcher as any);
  expect(result).toEqual({ key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'fail', list_error: 'access_denied' });
  expect(JSON.stringify(result)).not.toContain('private response');
});

it('reports selected mode and capability gates without switching modes or exposing settings', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('atlas_agent_get') ? null : [])));
  const app = new Hono<any>();
  registerAssistRoutes(app, { authFailReason: async () => 'ok', clientIp: () => 'test', requireOwner: () => ({ ok: true, username: 'alice' }) } as any);
  const bindings: any = { ...env, ENVIRONMENT: 'production', AGENT_HISTORY_STORAGE: 'supabase' };
  const request = () => app.request('/api/admin/agent-storage-probe', { method: 'POST' }, bindings);
  const before = (await (await request()).json() as any).data;
  expect(before).toMatchObject({ selected_storage: 'supabase', contract_verified: false, supabase_advertised: false, write_test_performed: false });
  bindings.AGENT_HISTORY_CONTRACT_VERIFIED = '1';
  const after = (await (await request()).json() as any).data;
  expect(after).toMatchObject({ selected_storage: 'supabase', contract_verified: true, supabase_advertised: true, storage_mode_changed: false });
  expect(JSON.stringify(after)).not.toContain(key); expect(JSON.stringify(after)).not.toContain('sb_secret_test');
});

it('runs both read-only probes concurrently for lower readiness latency', async () => {
  const resolvers: Array<(response: Response) => void> = [];
  const fetcher = vi.fn((_url: string) => new Promise<Response>(resolve => resolvers.push(resolve)));
  const running = probeAgentStorage(env, fetcher as any);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  for (const [index, call] of fetcher.mock.calls.entries()) {
    const url = String(call[0]);
    resolvers[index](Response.json(url.endsWith('/atlas_agent_get') ? null : []));
  }
  expect(await running).toMatchObject({ key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'pass' });
});
