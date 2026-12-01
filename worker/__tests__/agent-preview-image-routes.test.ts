import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { registerMailboxRoutes } from '../routes/mailbox';
import { agentAccountId, agentCleanupQueueDraft, putAgentDraft } from '../lib/agentSupabaseDraft';
import { runAgentCleanupDraft } from '../../experiments/agent-storage/cleanup';
import { collectPreviewImageReferences, preparePreviewImageExport } from '../../src/lib/agentPreviewImageExport';
import { uploadPreviewImageReferences } from '../../src/lib/agentPreviewImageUpload';

afterEach(() => vi.unstubAllGlobals());
it.each(['preview', 'production-beta'])('encrypts %s images, restricts access, and queues cleanup on deletion', async (mode) => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(readFileSync('supabase/agent-preparation.sql', 'utf8'));
    await db.exec(readFileSync('supabase/agent-rpc-draft.sql', 'utf8'));
    vi.stubGlobal('fetch', vi.fn(async (url: any, options: any) => {
      const op = String(url).split('/').pop() || '', b = JSON.parse(options.body);
      const calls: Record<string, [string, any[]]> = {
        atlas_agent_get: ['select public.atlas_agent_get($1,$2) as v', [b.p_account, b.p_thread]],
        atlas_agent_put: ['select public.atlas_agent_put($1,$2,$3,$4,$5) as v', [b.p_account, b.p_thread, b.p_payload, b.p_expected_version, b.p_summary]],
        atlas_agent_upload_begin: ['select public.atlas_agent_upload_begin($1,$2,$3) as v', [b.p_account, b.p_thread, b.p_image]],
        atlas_agent_upload_finish: ['select public.atlas_agent_upload_finish($1,$2,$3,$4) as v', [b.p_account, b.p_thread, b.p_image, b.p_removed]],
        atlas_agent_tombstone: ['select public.atlas_agent_tombstone($1,$2) as v', [b.p_account, b.p_thread]],
        atlas_agent_expire: ['select public.atlas_agent_expire($1) as v', [b.p_limit]],
        atlas_agent_cleanup_claim: ['select public.atlas_agent_cleanup_claim($1,$2) as v', [b.p_token, b.p_limit]],
        atlas_agent_cleanup_finish: ['select public.atlas_agent_cleanup_finish($1,$2,$3,$4) as v', [b.p_account, b.p_thread, b.p_token, b.p_complete]],
      };
      if (!calls[op]) throw new Error('unexpected RPC');
      return Response.json((await db.query<any>(calls[op][0], calls[op][1])).rows[0].v);
    }));
    const objects = new Map<string, string>();
    const bucket: any = {
      put: vi.fn(async (key: string, value: string) => { objects.set(key, value); return {}; }),
      get: vi.fn(async (key: string) => { const value = objects.get(key); return value === undefined ? null : { size: value.length, text: async () => value }; }),
      list: vi.fn(async ({ prefix }: any) => ({ objects: [...objects.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })), truncated: false })),
      delete: vi.fn(async (keys: string | string[]) => { for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key); }),
    };
    const env: any = { ENVIRONMENT: 'agent-storage-test', AGENT_STORAGE_PREVIEW: '1', SUPABASE_JOURNAL_URL: 'https://project.supabase.co', SUPABASE_JOURNAL_SECRET_KEY: 'sb_secret_test', AGENT_HISTORY_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(42))), IMAGES: bucket };
    if (mode === 'production-beta') Object.assign(env, { ENVIRONMENT: 'production', AGENT_HISTORY_STORAGE: 'supabase', AGENT_IMAGE_STORAGE: 'r2-beta', AGENT_CLEANUP_ENABLED: '1' });
    await putAgentDraft(env, 'alice', 'thread', JSON.stringify({ title: 'test', messages: [] }), null, { title: 'test', message_count: 0 });
    const app = new Hono<any>(); registerMailboxRoutes(app, { sessionUserFromHeader: (header: string) => ({ username: header.slice(7), role: 'user' }) } as any);
    const request = (method: string, path: string, user = 'alice', body?: string, runtime = env) => app.request(path, { method, headers: { Authorization: `Bearer ${user}`, 'Content-Type': 'application/json' }, ...(body !== undefined ? { body } : {}) }, runtime);
    const root = '/api/admin/agent/threads/thread'; const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWMQkdP4D8IACV8CsyEAFtAAAAAASUVORK5CYII=';
    const spoofed = await request('POST', `${root}/images`, 'alice', JSON.stringify({ data_url: 'data:image/png;base64,aGVsbG8=' }));
    expect(spoofed.status).toBe(400); expect(objects.size).toBe(0);
    const uploadClient = {
      getAgentThread: async () => await (await request('GET', root)).json() as any,
      uploadAgentPreviewImage: async (_thread: string, value: string) => {
        const result = await request('POST', `${root}/images`, 'alice', JSON.stringify({ data_url: value }));
        if (!result.ok) throw new Error('upload failed');
        return await result.json() as any;
      },
    };
    const [imageId] = mode === 'preview' ? await uploadPreviewImageReferences(uploadClient, { storage: 'supabase-preview', image_api: 'experimental' }, 'thread', '1', [dataUrl], () => true) : [(await uploadClient.uploadAgentPreviewImage('thread', dataUrl)).data.id];
    expect(imageId).toMatch(/^[a-f0-9]{32}$/); expect(objects.size).toBe(1);
    expect([...objects.values()][0]).not.toContain('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWMQkdP4D8IACV8CsyEAFtAAAAAASUVORK5CYII=');
    const read = await request('GET', `${root}/images/${imageId}`); const normalizedUrl=(await read.json() as any).data.data_url; expect(normalizedUrl).toMatch(/^data:image\/webp;base64,/);
    expect(read.headers.get('cache-control')).toContain('no-store');
    expect((await request('GET', `${root}/images/${imageId}`, 'bob')).status).toBe(404);
    const exportClient = (user: string) => ({
      getAgentThread: async () => { const result = await request('GET', root, user); if (!result.ok) throw new Error('thread unavailable'); return await result.json() as any; },
      getAgentPreviewImage: async (_thread: string, image: string) => { const result = await request('GET', `${root}/images/${image}`, user); if (!result.ok) throw new Error('image unavailable'); return await result.json() as any; },
    });
    const saveRefs = (refs: string[], expected = '1', user = 'alice') => request('PUT', root, user, JSON.stringify({ title: 'test', messages: [{ role: 'user', text: 'photo', image_refs: refs }], expected_version: expected }));
    expect((await saveRefs(['f'.repeat(32)])).status).toBe(422);
    expect((await saveRefs([imageId], '1', 'bob')).status).toBe(422);
    expect((await saveRefs([imageId])).status).toBe(200);
    expect((await saveRefs([imageId], '1')).status).toBe(409);
    const saved = await (await request('GET', root)).json() as any;
    expect(saved.data.messages[0].image_refs).toEqual([imageId]); expect(saved.meta.version).toBe('2');
    const extracted = collectPreviewImageReferences(saved.data.messages);
    expect(extracted.ids).toEqual([imageId]);
    if (mode === 'preview') {
      const exportCopy = await preparePreviewImageExport(exportClient('alice'), 'thread', '2', extracted.ids, () => true);
      expect(exportCopy.images).toEqual([{ id: imageId, data_url: normalizedUrl }]);
    } else {
      await expect(preparePreviewImageExport(exportClient('alice'), 'thread', '2', extracted.ids, () => true)).rejects.toThrow();
      const exportCopy = await preparePreviewImageExport(exportClient('alice'), 'thread', '2', extracted.ids, () => true, 'supabase');
      expect(exportCopy.images).toEqual([{ id: imageId, data_url: normalizedUrl }]);
    }
    expect([...objects.values()][0]).not.toContain('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWMQkdP4D8IACV8CsyEAFtAAAAAASUVORK5CYII='); // the export does not replace the encrypted object
    await expect(preparePreviewImageExport(exportClient('bob'), 'thread', '2', [imageId], () => true)).rejects.toThrow();

    expect((await request('POST', `${root}/images`, 'alice', JSON.stringify({ data_url: 'data:text/html;base64,YQ==' }))).status).toBe(400);
    expect((await request('POST', `${root}/images`, 'alice', 'x'.repeat(1_340_001))).status).toBe(413);
    expect((await request('GET', `${root}/images/${imageId}`, 'alice', undefined, { ...env, ENVIRONMENT: 'production', AGENT_IMAGE_STORAGE: undefined })).status).toBe(404);
    if (mode === 'production-beta') {
      expect((await request('GET', `${root}/images/${imageId}`, 'alice', undefined, { ...env, AGENT_CLEANUP_ENABLED: '0' })).status).toBe(404);
      expect((await request('GET', `${root}/images/${imageId}`, 'alice', undefined, { ...env, ATLAS_DEMO: '1' })).status).toBe(404);
    }
    const deleted = await request('DELETE', root); expect((await deleted.json() as any).meta.image_cleanup_pending).toBe(true);
    expect((await request('GET', `${root}/images/${imageId}`)).status).toBe(404);
    await expect(preparePreviewImageExport(exportClient('alice'), 'thread', '2', [imageId], () => true)).rejects.toThrow();
    expect(objects.size).toBe(1); // tombstone is not a claim of physical deletion
    expect(await runAgentCleanupDraft(agentCleanupQueueDraft(env), bucket)).toEqual({ expired: 0, claimed: 1, failed: 0, pending: 0 });
    expect(objects.size).toBe(0);
    expect((await db.query<any>('select count(*)::int as n from public.atlas_agent_cleanup_queue where account_id=$1', [await agentAccountId('alice')])).rows[0].n).toBe(0);
  } finally { await db.close(); }
});

it('never acknowledges cleanup when an uncertain R2 upload can appear after deletion', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(readFileSync('supabase/agent-preparation.sql', 'utf8')); await db.exec(readFileSync('supabase/agent-rpc-draft.sql', 'utf8'));
    const calls: Record<string, string[]> = {
      atlas_agent_put: ['p_account', 'p_thread', 'p_payload', 'p_expected_version', 'p_summary'],
      atlas_agent_get: ['p_account', 'p_thread'], atlas_agent_upload_begin: ['p_account', 'p_thread', 'p_image'],
      atlas_agent_upload_finish: ['p_account', 'p_thread', 'p_image', 'p_removed'], atlas_agent_tombstone: ['p_account', 'p_thread'],
      atlas_agent_expire: ['p_limit'], atlas_agent_cleanup_claim: ['p_token', 'p_limit'], atlas_agent_cleanup_finish: ['p_account', 'p_thread', 'p_token', 'p_complete'],
    };
    vi.stubGlobal('fetch', vi.fn(async (url: any, options: any) => {
      const op = String(url).split('/').pop()!, args = calls[op]; if (!args) throw new Error('unexpected RPC');
      const body = JSON.parse(options.body);
      return Response.json((await db.query<any>(`select public.${op}(${args.map((_, i) => `$${i + 1}`).join(',')}) as v`, args.map(k => body[k]))).rows[0].v);
    }));
    const objects = new Map<string, string>(); let late: { key: string; value: string } | undefined;
    const bucket: any = {
      put: vi.fn(async (key: string, value: string) => { late = { key, value }; throw new Error('ack lost; write may finish later'); }),
      get: vi.fn(), list: vi.fn(async ({ prefix }: any) => ({ objects: [...objects.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })), truncated: false })),
      delete: vi.fn(async (keys: string | string[]) => { for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key); }),
    };
    const env: any = { ENVIRONMENT: 'agent-storage-test', AGENT_STORAGE_PREVIEW: '1', SUPABASE_JOURNAL_URL: 'https://project.supabase.co', SUPABASE_JOURNAL_SECRET_KEY: 'sb_secret_test', AGENT_HISTORY_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(42))), IMAGES: bucket };
    await putAgentDraft(env, 'alice', 'thread', JSON.stringify({ title: 'test', messages: [] }), null, { title: 'test', message_count: 0 });
    const app = new Hono<any>(); registerMailboxRoutes(app, { sessionUserFromHeader: () => ({ username: 'alice', role: 'user' }) } as any);
    const root = '/api/admin/agent/threads/thread';
    const upload = await app.request(`${root}/images`, { method: 'POST', headers: { Authorization: 'Bearer alice', 'Content-Type': 'application/json' }, body: JSON.stringify({ data_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWMQkdP4D8IACV8CsyEAFtAAAAAASUVORK5CYII=' }) }, env);
    expect(upload.status).toBe(503); expect(late).toBeDefined();
    await app.request(root, { method: 'DELETE', headers: { Authorization: 'Bearer alice' } }, env);
    expect((await runAgentCleanupDraft(agentCleanupQueueDraft(env), bucket)).pending).toBe(1);
    objects.set(late!.key, late!.value); // PUT completes after the first empty listing
    await db.exec("update public.atlas_agent_cleanup_queue set next_attempt_at = now() - interval '1 second'");
    expect((await runAgentCleanupDraft(agentCleanupQueueDraft(env), bucket)).pending).toBe(1);
    expect(objects.size).toBe(0);
    expect((await db.query<any>('select count(*)::int n from public.atlas_agent_upload_intents')).rows[0].n).toBe(1);
    expect((await db.query<any>('select count(*)::int n from public.atlas_agent_cleanup_queue')).rows[0].n).toBe(1);
  } finally { await db.close(); }
});
