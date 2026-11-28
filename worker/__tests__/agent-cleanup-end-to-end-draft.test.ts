import { expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { agentAccountId, agentCleanupQueueDraft } from '../lib/agentSupabaseDraft';
import { runAgentCleanupDraft } from '../../experiments/agent-storage/cleanup';
import { runScheduledAgentCleanup } from '../lib/agentCleanupScheduled';

it('connects the queue RPCs to bounded R2 deletion without completing during an unresolved upload', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(readFileSync('supabase/agent-preparation.sql', 'utf8'));
    await db.exec(readFileSync('supabase/agent-rpc-draft.sql', 'utf8'));
    const account = await agentAccountId('alice'); const image = 'a'.repeat(32);
    await db.query('select public.atlas_agent_put($1,$2,$3,$4,$5)', [account, 'thread', 'cipher', null, 'summary']);
    await db.query('select public.atlas_agent_upload_begin($1,$2,$3)', [account, 'thread', image]);
    await db.query('select public.atlas_agent_tombstone($1,$2)', [account, 'thread']);
    const env: any = { SUPABASE_JOURNAL_URL: 'https://project.supabase.co', SUPABASE_JOURNAL_SECRET_KEY: 'sb_secret_test' };
    const fetcher = vi.fn(async (url: any, init: any) => {
      const name = String(url).split('/').pop(); const b = JSON.parse(init.body);
      if (name === 'atlas_agent_expire') return Response.json((await db.query<any>('select public.atlas_agent_expire($1) as result', [b.p_limit])).rows[0].result);
      if (name === 'atlas_agent_cleanup_claim') return Response.json((await db.query<any>('select public.atlas_agent_cleanup_claim($1,$2) as result', [b.p_token, b.p_limit])).rows[0].result);
      if (name === 'atlas_agent_cleanup_finish') return Response.json((await db.query<any>('select public.atlas_agent_cleanup_finish($1,$2,$3,$4) as result', [b.p_account, b.p_thread, b.p_token, b.p_complete])).rows[0].result);
      throw new Error('unexpected RPC');
    }) as any;
    const objects = new Map([[`agent-images/v1/${account}/thread/${image}`, 'encrypted']]);
    const bucket: any = { list: vi.fn(async ({ prefix }: any) => ({ objects: [...objects.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })), truncated: false })), delete: vi.fn(async (keys: string[]) => keys.forEach(k => objects.delete(k))) };
    const queue = agentCleanupQueueDraft(env, fetcher);
    expect(await runAgentCleanupDraft(queue, bucket)).toEqual({ expired: 0, claimed: 1, failed: 0, pending: 1 });
    expect(objects.size).toBe(0);
    expect((await db.query<any>('select count(*)::int n from public.atlas_agent_cleanup_queue')).rows[0].n).toBe(1);
    // The upload is now known completed and the object's deletion confirmed.
    await db.query('select public.atlas_agent_upload_finish($1,$2,$3,$4)', [account, 'thread', image, true]);
    await db.exec("update public.atlas_agent_cleanup_queue set next_attempt_at = now() - interval '1 second'");
    vi.stubGlobal('fetch', fetcher);
    expect(await runScheduledAgentCleanup({ ...env, ENVIRONMENT: 'production', AGENT_HISTORY_STORAGE: 'supabase', AGENT_CLEANUP_ENABLED: '1', IMAGES: bucket })).toEqual({ skipped: false, expired: 0, claimed: 1, failed: 0, pending: 0 });
    expect((await db.query<any>('select count(*)::int n from public.atlas_agent_cleanup_queue')).rows[0].n).toBe(0);
  } finally { vi.unstubAllGlobals(); await db.close(); }
});

it('expires only inactive Agent conversations, deletes their transcripts and scoped images, and preserves active and unrelated objects', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(readFileSync('supabase/agent-preparation.sql', 'utf8'));
    await db.exec(readFileSync('supabase/agent-rpc-draft.sql', 'utf8'));
    const account = await agentAccountId('alice');
    for (const thread of ['expired', 'active']) {
      await db.query('select public.atlas_agent_put($1,$2,$3,$4,$5)', [account, thread, 'encrypted-content', null, 'encrypted-summary']);
      await db.query('select public.atlas_agent_transcript_put($1,$2,$3,$4)', [account, thread, 'encrypted-context', null]);
    }
    await db.exec("update public.atlas_agent_conversations set last_activity_at = now() - interval '31 days' where thread_id = 'expired'");
    const fetcher = vi.fn(async (url: any, init: any) => {
      const name = String(url).split('/').pop(); const b = JSON.parse(init.body);
      if (name === 'atlas_agent_expire') return Response.json((await db.query<any>('select public.atlas_agent_expire($1) as result', [b.p_limit])).rows[0].result);
      if (name === 'atlas_agent_cleanup_claim') return Response.json((await db.query<any>('select public.atlas_agent_cleanup_claim($1,$2) as result', [b.p_token, b.p_limit])).rows[0].result);
      if (name === 'atlas_agent_cleanup_finish') return Response.json((await db.query<any>('select public.atlas_agent_cleanup_finish($1,$2,$3,$4) as result', [b.p_account, b.p_thread, b.p_token, b.p_complete])).rows[0].result);
      throw new Error('unexpected RPC');
    });
    vi.stubGlobal('fetch', fetcher);
    const expiredImage = `agent-images/v1/${account}/expired/${'a'.repeat(32)}`;
    const activeImage = `agent-images/v1/${account}/active/${'b'.repeat(32)}`;
    const unrelated = 'products/private.jpg';
    const objects = new Map([[expiredImage, 'encrypted'], [activeImage, 'encrypted'], [unrelated, 'image']]);
    const bucket: any = { list: vi.fn(async ({ prefix }: any) => ({ objects: [...objects.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })), truncated: false })), delete: vi.fn(async (keys: string[]) => keys.forEach(k => objects.delete(k))) };
    const env: any = { ENVIRONMENT: 'production', AGENT_HISTORY_STORAGE: 'supabase', AGENT_CLEANUP_ENABLED: '1', SUPABASE_JOURNAL_URL: 'https://project.supabase.co', SUPABASE_JOURNAL_SECRET_KEY: 'sb_secret_test', IMAGES: bucket };
    expect(await runScheduledAgentCleanup(env)).toEqual({ skipped: false, expired: 1, claimed: 1, failed: 0, pending: 0 });
    const rows = (await db.query<any>('select thread_id, encrypted_payload, encrypted_summary, deleted_at from public.atlas_agent_conversations order by thread_id')).rows;
    expect(rows.find(r => r.thread_id === 'expired')).toMatchObject({ encrypted_payload: '', encrypted_summary: null });
    expect(rows.find(r => r.thread_id === 'expired').deleted_at).not.toBeNull();
    expect(rows.find(r => r.thread_id === 'active')).toMatchObject({ encrypted_payload: 'encrypted-content', deleted_at: null });
    expect((await db.query<any>('select thread_id from public.atlas_agent_transcripts')).rows).toEqual([{ thread_id: 'active' }]);
    expect(objects.has(expiredImage)).toBe(false); expect(objects.has(activeImage)).toBe(true); expect(objects.has(unrelated)).toBe(true);
    expect(await runScheduledAgentCleanup(env)).toEqual({ skipped: false, expired: 0, claimed: 0, failed: 0, pending: 0 });
  } finally { vi.unstubAllGlobals(); await db.close(); }
});

it('enforces the 30-day boundary, counts writes as activity, and expires in bounded batches', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(readFileSync('supabase/agent-preparation.sql', 'utf8'));
    await db.exec(readFileSync('supabase/agent-rpc-draft.sql', 'utf8'));
    // A single transaction freezes now(), so the exact boundary is deterministic.
    await db.exec('begin');
    for (const thread of ['exact', 'old', 'read-only', 'updated', 'transcript']) {
      await db.query('select public.atlas_agent_put($1,$2,$3,$4,$5)', ['synthetic', thread, 'cipher', null, 'summary']);
    }
    await db.exec("update public.atlas_agent_conversations set last_activity_at = now() - interval '30 days' where thread_id = 'exact'; update public.atlas_agent_conversations set last_activity_at = now() - interval '31 days' where thread_id = 'old'; update public.atlas_agent_conversations set last_activity_at = now() - interval '29 days' where thread_id in ('read-only','updated','transcript')");
    const get = async (id: string) => (await db.query<any>('select public.atlas_agent_get($1,$2) v', ['synthetic', id])).rows[0].v;
    expect(await get('exact')).toBeNull();
    expect(await get('read-only')).not.toBeNull();
    expect((await db.query<any>("select last_activity_at = now() - interval '29 days' as unchanged from public.atlas_agent_conversations where thread_id='read-only'")).rows[0].unchanged).toBe(true);
    expect((await db.query<any>('select public.atlas_agent_put($1,$2,$3,$4,$5) v', ['synthetic', 'updated', 'updated-cipher', '1', 'summary'])).rows[0].v.ok).toBe(true);
    expect((await db.query<any>('select public.atlas_agent_transcript_put($1,$2,$3,$4) v', ['synthetic', 'transcript', 'context-cipher', null])).rows[0].v.ok).toBe(true);
    expect((await db.query<any>("select count(*)::int n from public.atlas_agent_conversations where thread_id in ('updated','transcript') and last_activity_at = now()")).rows[0].n).toBe(2);
    expect((await db.query<any>('select public.atlas_agent_expire(1) v')).rows[0].v).toBe(1);
    expect((await db.query<any>("select thread_id from public.atlas_agent_conversations where deleted_at is not null")).rows).toEqual([{ thread_id: 'old' }]);
    expect((await db.query<any>('select public.atlas_agent_expire(1) v')).rows[0].v).toBe(1);
    expect((await db.query<any>('select public.atlas_agent_expire(1) v')).rows[0].v).toBe(0);
    expect((await db.query<any>("select thread_id from public.atlas_agent_conversations where deleted_at is null order by thread_id")).rows.map(r => r.thread_id)).toEqual(['read-only', 'transcript', 'updated']);
    await db.exec('rollback');
  } finally { await db.close(); }
});
