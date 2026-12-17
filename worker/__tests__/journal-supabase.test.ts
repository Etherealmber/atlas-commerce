import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { enqueueBufferedApi, withBufferedJournal } from '../lib/journalBuffered';
import { enqueueRivetJournal, drainRivetJournal, getRivetJournalStatus } from '../lib/journalRivet';
import { writeAudit } from '../lib/authHelpers';
import { registerUsersAdminRoutes } from '../routes/usersAdmin';
import { supabaseJournalConfig } from '../lib/journalSupabase';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const pending = new Map<string, any>();
  let lastFailure: { reason: string; at: string } | null = null;
  const actor = {
    enqueueBatch: vi.fn(async ({ items }: { items: any[] }) => {
      for (const item of items) pending.set(item.path, item);
      return { accepted: true, accepted_count: items.length };
    }),
    nextBatch: vi.fn(async ({ limit }: { limit: number }) => ({ items: [...pending.values()].slice(0, limit) })),
    acknowledge: vi.fn(async ({ paths }: { paths: string[] }) => {
      let removed = 0;
      for (const path of paths) if (pending.delete(path)) removed++;
      if (!pending.size) lastFailure = null;
      return { acknowledged: true, removed_count: removed, pending_count: pending.size };
    }),
    status: vi.fn(async () => ({ pending_count: pending.size, oldest_pending: null, last_failure: lastFailure })),
    recordFailure: vi.fn(async ({ reason }: { reason: string }) => {
      lastFailure = { reason, at: new Date().toISOString() };
      return { recorded: true };
    }),
  };
  const createClient = vi.fn(() => ({ journalBuffer: { getOrCreate: () => actor } }) as any);
  const enqueue = (env: any, item: any) => enqueueRivetJournal(env, item, createClient);
  const db = { prepare: vi.fn(() => { throw new Error('D1 journal forbidden'); }) };
  const env: any = {
    DB: db,
    JOURNAL_ARCHIVE_MODE: 'supabase',
    JOURNAL_BUFFER_BACKEND: 'rivet',
    RIVET_TOKEN: 'local-test-token',
    JOURNAL_ENCRYPTION_KEY: btoa('k'.repeat(32)),
    SUPABASE_JOURNAL_URL: 'https://example.supabase.co',
    SUPABASE_JOURNAL_SECRET_KEY: 'sb_secret_test',
  };
  return {
    env, actor, pending, db, enqueue, createClient,
    drain: () => drainRivetJournal(env, createClient),
    status: () => getRivetJournalStatus(env, undefined, createClient),
  };
}

it('queues encrypted API and audit events and delivers to Supabase without R2 or D1', async () => {
  const f = setup(); const events = new Map<string, any>();
  const trace = 'a3dc008a-7cb5-4c34-aa8f-bfa8a82d7ca7';
  const fetch = vi.fn(async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    expect(init.headers.apikey).toBe('sb_secret_test');
    expect(init.headers.Authorization).toBeUndefined();
    for (const event of body.p_items) events.set(event.p_key, event);
    return Response.json({ accepted: true, count: body.p_items.length });
  });
  vi.stubGlobal('fetch', fetch);
  await enqueueBufferedApi(f.env, { method: 'GET', path: '/api/products?token=private', status: 200, ms: 3, username: 'alice', role: 'owner', ip: null, ua: null, request_id: null, journal_trace_id: trace, surface: null, country: null, city: null, region: null, asn: null, as_org: null, device_context: { language: 'fr-FR', timezone: 'Africa/Casablanca' } }, f.enqueue);
  await withBufferedJournal(f.env, () => writeAudit(f.env.DB, { username: 'alice', action: 'product.create', entity: 'products', entity_id: 42 }), { journal_trace_id: trace }, f.enqueue);
  expect(f.pending.size).toBe(2);
  for (const item of f.pending.values()) expect(atob(item.ciphertext)).not.toContain('alice');
  await f.drain();
  expect(f.pending.size).toBe(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(events.size).toBe(2);
  expect(f.db.prepare).not.toHaveBeenCalled();
  const rows = [...events.values()];
  expect(rows.every(row => row.p_data.journal_trace_id === trace)).toBe(true);
  expect(JSON.stringify(rows)).not.toContain('token=private');
  expect(rows.find(row => row.p_kind === 'api').p_data.path).toBe('/api/products');
  expect(rows.find(row => row.p_kind === 'api').p_data.device_context).toEqual({ language: 'fr-FR', timezone: 'Africa/Casablanca' });
  expect(rows.find(row => row.p_kind === 'audit').p_data).toMatchObject({ action: 'product.create', entity_id: '42' });
});

it('retains the same encrypted event after a Supabase outage and clears safe queue status after delivery', async () => {
  const f = setup(); const paths: string[] = []; let outage = true;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
    const items = JSON.parse(init.body).p_items;
    paths.push(items[0].p_key);
    if (outage) return new Response('private upstream detail', { status: 503 });
    return Response.json({ accepted: true, count: items.length });
  }));
  await withBufferedJournal(f.env, () => writeAudit(f.env.DB, { action: 'private action' }), undefined, f.enqueue);
  await f.drain();
  expect(f.pending.size).toBe(1);
  expect((await f.status()).last_failure?.reason).toBe('service');
  expect(JSON.stringify(await f.status())).not.toMatch(/private action|upstream detail|sb_secret/);
  outage = false;
  await f.drain();
  expect(paths[0]).toBe(paths[1]);
  expect(f.pending.size).toBe(0);
  expect((await f.status()).last_failure).toBeNull();
  expect(f.db.prepare).not.toHaveBeenCalled();
});

it('guards Supabase credentials, protects owner-only pages, and reports bounded Rivet status', async () => {
  expect(() => supabaseJournalConfig({ SUPABASE_JOURNAL_URL: 'https://supabase.co.evil.example/', SUPABASE_JOURNAL_SECRET: 'x' })).toThrow();
  const f = setup(); const app = new Hono<any>(); let allowed = false;
  const fetch = vi.fn(async (url: string, init: any) => {
    expect(url).toContain('/rpc/atlas_journal_page');
    expect(JSON.parse(init.body)).toMatchObject({ p_kind: 'audit', p_range: '7d', p_stats: true });
    return Response.json({ data: [{ id: 1, action: 'create' }], meta: { has_more: false, next_cursor: null, stats: { total: 1 } } });
  });
  vi.stubGlobal('fetch', fetch);
  const deps: any = {
    requireOwner: (c: any) => allowed ? { ok: true, username: 'owner' } : { ok: false, response: c.json({ error: 'Forbidden' }, 403) },
    createRivetClient: f.createClient,
  };
  registerUsersAdminRoutes(app, deps);
  expect((await app.request('/api/admin/audit?stats=1', {}, f.env)).status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
  allowed = true;
  expect(await (await app.request('/api/admin/journal-mode', {}, f.env)).json()).toMatchObject({ data: { mode: 'supabase' } });
  const res = await app.request('/api/admin/audit?stats=1', {}, f.env);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ data: [{ action: 'create' }], meta: { stats: { total: 1 } } });
  expect((await app.request('/api/admin/api-log?cursor=bad', {}, f.env)).status).toBe(400);
  expect((await app.request('/api/admin/audit/export', {}, f.env)).status).toBe(409);
  expect((await app.request('/api/admin/audit/explain', { method: 'POST' }, f.env)).status).toBe(400);
  expect((await app.request('/api/admin/journal-buffer-status', {}, f.env)).status).toBe(200);
  expect((await (await app.request('/api/admin/journal-buffer-status', {}, f.env)).json() as any).data).toMatchObject({ backend: 'rivet', pending_count: 0, config_valid: true });
  expect(f.db.prepare).not.toHaveBeenCalled();
});

it('does not fan out a failed Supabase batch into unbounded per-event retries', async () => {
  const f = setup();
  const fetch = vi.fn(async (url: string) => url.endsWith('_batch') ? new Response(null, { status: 404 }) : new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', fetch);
  for (let i = 0; i < 10; i++) await withBufferedJournal(f.env, () => writeAudit(f.env.DB, { action: `event-${i}` }), undefined, f.enqueue);
  await f.drain();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(f.pending.size).toBe(10);
  expect((await f.status()).last_failure?.reason).toBe('schema');
  expect(f.db.prepare).not.toHaveBeenCalled();
});

it('does not use D1 or a legacy queue when the Rivet selection is missing', async () => {
  const f = setup(); const legacyCalls = vi.fn();
  f.env.JOURNAL_BUFFER = { idFromName: () => 'id', get: () => ({ fetch: legacyCalls }) };
  await expect(enqueueBufferedApi({ ...f.env, JOURNAL_BUFFER_BACKEND: '' }, { method: 'GET', path: '/api/products', status: 200, ms: 1, username: null, role: null, ip: null, ua: null, request_id: null, surface: null, country: null, city: null, region: null, asn: null, as_org: null }, f.enqueue)).rejects.toThrow('Rivet journal backend required');
  expect(legacyCalls).not.toHaveBeenCalled();
  expect(f.pending.size).toBe(0);
  expect(f.db.prepare).not.toHaveBeenCalled();
});
