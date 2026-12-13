import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { enqueueBufferedApi, withBufferedJournal } from '../lib/journalBuffered';
import { enqueueRivetJournal, drainRivetJournal } from '../lib/journalRivet';
import { writeAudit } from '../lib/authHelpers';
import { readArchivedApiCall, readArchivedJournal, listArchivedJournal } from '../lib/journalArchive';
import { registerUsersAdminRoutes } from '../routes/usersAdmin';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const pending = new Map<string, any>();
  const objects = new Map<string, Uint8Array>();
  let lastFailure: { reason: string; at: string } | null = null;
  let failAfterAccept = 0;
  let enqueueAttempts: string[] = [];
  const actor = {
    enqueueBatch: vi.fn(async ({ items }: { items: any[] }) => {
      for (const item of items) pending.set(item.path, item);
      enqueueAttempts.push(items.map(item => JSON.stringify(item)).join('\n'));
      if (failAfterAccept > 0) { failAfterAccept--; throw new Error('ack lost'); }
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
  const bucket = {
    async list(options: { prefix: string }) {
      return { objects: [...objects.keys()].filter(key => key.startsWith(options.prefix)).map(key => ({ key })), truncated: false };
    },
    async put(key: string, data: Uint8Array) { if (!objects.has(key)) objects.set(key, data.slice()); },
    async get(key: string) {
      const value = objects.get(key);
      return value ? { arrayBuffer: async () => value.slice().buffer } : null;
    },
  };
  const env: any = {
    DB: db,
    JOURNAL_ARCHIVE_MODE: 'buffered',
    JOURNAL_BUFFER_BACKEND: 'rivet',
    RIVET_TOKEN: 'local-test-token',
    JOURNAL_ARCHIVE: bucket,
    JOURNAL_ENCRYPTION_KEY: btoa('k'.repeat(32)),
  };
  return {
    env, actor, pending, objects, db, enqueue,
    drain: () => drainRivetJournal(env, createClient),
    retryAfterAcceptedOnce() { failAfterAccept = 1; },
    attempts: () => enqueueAttempts,
  };
}

describe('Rivet-only buffered journal producers', () => {
  it('encrypts API and audit events, drains to the private R2 archive, and never writes journal rows to D1', async () => {
    const f = setup();
    await enqueueBufferedApi(f.env, { method: 'GET', path: '/api/items?token=secret', status: 200, ms: 1, username: 'alice', role: 'owner', ip: null, ua: null, request_id: null, surface: null, country: null, city: null, region: null, asn: null, as_org: null }, f.enqueue);
    await withBufferedJournal(f.env, () => writeAudit(f.env.DB, { username: 'alice', action: 'update', entity: 'products', entity_id: 5, detail: 'private detail' }), undefined, f.enqueue);
    expect(f.pending.size).toBe(2);
    for (const item of f.pending.values()) expect(atob(item.ciphertext)).not.toContain('alice');

    await expect(f.drain()).resolves.toMatchObject({ processed: 2, remaining: 0 });
    expect(f.pending.size).toBe(0);
    const apiPath = [...f.objects.keys()].find(path => path.startsWith('api-journal/'))!;
    expect(await readArchivedApiCall(f.env, apiPath)).toMatchObject({ username: 'alice', path: '/api/items' });
    const auditPath = [...f.objects.keys()].find(path => path.startsWith('audit-journal/'))!;
    expect(await readArchivedJournal(f.env, auditPath, 'audit')).toMatchObject({ username: 'alice', action: 'update', detail: 'private detail' });
    expect(await readArchivedJournal(f.env, auditPath, 'api')).toBeNull();
    const day = new Date().toISOString().slice(0, 10);
    expect((await listArchivedJournal(f.env, day, undefined, 'audit')).keys).toEqual([auditPath]);
    expect((await listArchivedJournal(f.env, day, undefined, 'api')).keys).toEqual([apiPath]);
    expect(f.db.prepare).not.toHaveBeenCalled();
  });

  it('retries a lost Rivet enqueue acknowledgement with the identical encrypted event', async () => {
    const f = setup();
    f.retryAfterAcceptedOnce();
    await withBufferedJournal(f.env, () => writeAudit(f.env.DB, { action: 'update' }), undefined, f.enqueue);
    expect(f.attempts()).toHaveLength(2);
    expect(f.attempts()[0]).toBe(f.attempts()[1]);
    expect(f.pending.size).toBe(1);
    await f.drain();
    expect(f.objects.size).toBe(1);
    expect(f.db.prepare).not.toHaveBeenCalled();
  });

  it('exposes archived records through the existing owner-only archive API', async () => {
    const f = setup();
    const router = new Hono<any>();
    registerUsersAdminRoutes(router, { requireOwner: () => ({ ok: true, username: 'owner' }) } as any);
    await enqueueBufferedApi(f.env, { method: 'POST', path: '/api/products?secret=ignored', status: 201, ms: 7, username: 'alice', role: 'owner', ip: '203.0.113.7', ua: null, request_id: null, surface: null, country: null, city: null, region: null, asn: null, as_org: null }, f.enqueue);
    await withBufferedJournal(f.env, () => writeAudit(f.env.DB, { username: 'alice', action: 'product.create', entity: 'products', entity_id: 12 }), undefined, f.enqueue);
    const day = new Date().toISOString().slice(0, 10);
    const list = async (kind: string) => {
      const response = await router.request(`/api/admin/journal-archive?kind=${kind}&day=${day}&include=entries`, {}, f.env);
      expect(response.status).toBe(200);
      return await response.json() as any;
    };
    expect((await list('api')).data).toHaveLength(0);
    await f.drain();
    expect((await list('api')).data[0]).toMatchObject({ unreadable: false, row: { method: 'POST', path: '/api/products', status: 201, username: 'alice' } });
    expect((await list('audit')).data[0]).toMatchObject({ unreadable: false, row: { action: 'product.create', entity: 'products', username: 'alice' } });
    expect(f.db.prepare).not.toHaveBeenCalled();
  });

  it('keeps per-request context isolated and correlates encrypted API and audit events', async () => {
    const f = setup();
    const trace = 'a3dc008a-7cb5-4c34-aa8f-bfa8a82d7ca7';
    await Promise.all([
      withBufferedJournal(f.env, () => writeAudit(f.env.DB, { username: 'alice', action: 'update' }), { journal_trace_id: trace, ip: '192.0.2.1', country: 'MA', device_context: { language: 'fr-FR' }, ua: 'Browser A' }, f.enqueue),
      withBufferedJournal(f.env, () => writeAudit(f.env.DB, { username: 'bob', action: 'update' }), { journal_trace_id: trace, ip: '192.0.2.2', country: 'JP', device_context: { language: 'ja' }, ua: 'Browser B' }, f.enqueue),
    ]);
    await enqueueBufferedApi(f.env, { method: 'PATCH', path: '/api/products/123?token=private', status: 200, ms: 5, username: 'alice', role: 'owner', ip: null, ua: null, request_id: null, journal_trace_id: trace, surface: null, country: null, city: null, region: null, asn: null, as_org: null }, f.enqueue);
    await f.drain();
    const records = await Promise.all([...f.objects.keys()].map(path => readArchivedJournal(f.env, path, path.startsWith('api-') ? 'api' : 'audit')));
    expect(records).toHaveLength(3);
    expect(records.every((row: any) => row.journal_trace_id === trace)).toBe(true);
    expect(records.find((row: any) => row.username === 'alice' && row.action === 'update')).toMatchObject({ ip: '192.0.2.1', country: 'MA', ua: 'Browser A', device_context: { language: 'fr-FR' } });
    expect(records.find((row: any) => row.username === 'bob')).toMatchObject({ ip: '192.0.2.2', country: 'JP', ua: 'Browser B', device_context: { language: 'ja' } });
    expect(JSON.stringify(records)).not.toContain('token=private');
    expect(records.find((row: any) => row.method === 'PATCH')).toMatchObject({ path: '/api/products/:id' });
  });

  it('fails closed without Rivet and never attempts a legacy DO enqueue', async () => {
    const f = setup();
    const legacyCalls = vi.fn();
    f.env.JOURNAL_BUFFER = { idFromName: () => 'legacy', get: () => ({ fetch: legacyCalls }) };
    await expect(enqueueBufferedApi({ ...f.env, JOURNAL_BUFFER_BACKEND: 'cloudflare' }, { method: 'GET', path: '/api/test', status: 200, ms: 0, username: null, role: null, ip: null, ua: null, request_id: null, surface: null, country: null, city: null, region: null, asn: null, as_org: null }, f.enqueue)).rejects.toThrow('Rivet journal backend required');
    await expect(enqueueBufferedApi({ ...f.env, JOURNAL_BUFFER_BACKEND: '' }, { method: 'GET', path: '/api/test', status: 200, ms: 0, username: null, role: null, ip: null, ua: null, request_id: null, surface: null, country: null, city: null, region: null, asn: null, as_org: null }, f.enqueue)).rejects.toThrow('Rivet journal backend required');
    expect(legacyCalls).not.toHaveBeenCalled();
    expect(f.pending.size).toBe(0);
    expect(f.db.prepare).not.toHaveBeenCalled();
  });

  it('rejects missing sink credentials before accepting an event', async () => {
    const f = setup();
    f.env.JOURNAL_ARCHIVE_MODE = 'supabase';
    f.env.SUPABASE_JOURNAL_URL = 'https://example.supabase.co';
    await expect(enqueueBufferedApi(f.env, { method: 'GET', path: '/api/test', status: 200, ms: 0, username: null, role: null, ip: null, ua: null, request_id: null, surface: null, country: null, city: null, region: null, asn: null, as_org: null }, f.enqueue)).rejects.toThrow();
    expect(f.pending.size).toBe(0);
    expect(f.db.prepare).not.toHaveBeenCalled();
  });
});
