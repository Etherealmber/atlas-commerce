import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import sharp from 'sharp';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { putAgentDraft } from '../lib/agentSupabaseDraft';
import { registerAssistRoutes } from '../routes/assist';
import { registerMailboxRoutes } from '../routes/mailbox';
import { probeAgentStorage } from '../lib/agentStorageProbe';

afterEach(() => vi.unstubAllGlobals());
it('uses Supabase transcripts for buffered and streaming turns in isolated preview, without R2', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(readFileSync('supabase/agent-preparation.sql', 'utf8'));
    await db.exec(readFileSync('supabase/agent-rpc-draft.sql', 'utf8'));
    let rejectWrite = false; let rejectRead = false; let rejectAudit = false; const prompts: string[] = [];
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (url: any, options: any) => {
      if (String(url).startsWith('https://project.supabase.co/rest/v1/rpc/')) {
        const action = String(url).split('/').pop(); const b = JSON.parse(options.body);
        if (rejectRead && (action === 'atlas_agent_get' || action === 'atlas_agent_list')) return new Response('private RPC details', { status: 503 });
        if (action === 'atlas_agent_list') return Response.json([]);
        if (action === 'atlas_agent_get') return Response.json((await db.query<any>('select public.atlas_agent_get($1,$2) as v', [b.p_account, b.p_thread])).rows[0].v);
        if (action === 'atlas_agent_put') return Response.json((await db.query<any>('select public.atlas_agent_put($1,$2,$3,$4,$5) as v', [b.p_account, b.p_thread, b.p_payload, b.p_expected_version, b.p_summary])).rows[0].v);
        if (action === 'atlas_agent_transcript_get') return Response.json((await db.query<any>('select public.atlas_agent_transcript_get($1,$2) as v', [b.p_account, b.p_thread])).rows[0].v);
        if (action === 'atlas_agent_transcript_put') {
          if (rejectWrite) return Response.json({ ok: false, conflict: true });
          return Response.json((await db.query<any>('select public.atlas_agent_transcript_put($1,$2,$3,$4) as v', [b.p_account, b.p_thread, b.p_payload, b.p_expected_version])).rows[0].v);
        }
        throw new Error(`unexpected RPC ${action}`);
      }
      const body = JSON.parse(options.body); const hasImage = JSON.stringify(body.messages).includes('data:image/'); expect(body.model).toBe(hasImage ? 'qwen/qwen3.8-27b' : 'openai/gpt-oss-20b'); prompts.push(JSON.stringify(body.messages));
      if (body.stream) return new Response('data: {"choices":[{"delta":{"content":"Stream reply"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
      return Response.json({ model: 'openai/gpt-oss-20b', choices: [{ message: { content: 'Buffered reply' } }], usage: { prompt_tokens: 20, completion_tokens: 10 } });
    }));
    const d1: any = { batch: async () => [], prepare: (sql:string) => ({ bind: () => ({ first: async () => sql.includes('FROM agent_controls') ? {blocked:0,daily_tokens:0,weekly_tokens:0} : null, all: async () => ({ results: [] }), run: async () => ({ success: true }) }), first: async () => null, all: async () => ({ results: [] }), run: async () => ({ success: true }) }) };
    const r2 = { get: vi.fn(), list: vi.fn(), put: vi.fn() };
    const env: any = { ENVIRONMENT: 'agent-storage-test', AGENT_STORAGE_PREVIEW: '1', SUPABASE_JOURNAL_URL: 'https://project.supabase.co', SUPABASE_JOURNAL_SECRET_KEY: 'sb_secret_test', AGENT_HISTORY_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(42))), GROQ_API_KEY: 'test', DB: d1, IMAGES: r2 };
    const app = new Hono<any>();
    registerMailboxRoutes(app, { sessionUserFromHeader: () => ({ username: 'alice', role: 'admin' }) } as any);
    registerAssistRoutes(app, { authFailReason: async () => 'invalid', sessionUserFromHeader: () => ({ username: 'alice', role: 'admin' }), clientIp: () => 'test', writeAudit: async () => { if (rejectAudit) throw new Error('SYNTHETIC_SECRET_DETAIL'); } } as any);
    const request = (path: string, body: object) => app.request(path, { method: 'POST', headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env);
    const first = await request('/api/assist/chat', { message: 'Bonjour', thread_id: 't1' });
    expect(first.status).toBe(409); expect(prompts).toHaveLength(0); // no snapshot, no provider call
    for (const path of ['/api/assist/chat', '/api/assist/chat/stream']) {
      expect((await request(path, { message: 'Bonjour' })).status).toBe(400);
      expect((await request(path, { message: 'Bonjour', thread_id: 'missing' })).status).toBe(409);
      expect((await request(path, { message: 'Bonjour', thread_id: 't1', documents: { name: 'x' } })).status).toBe(422);
      expect((await request(path, { message: 'Bonjour', thread_id: 't1', attachments: [{ name: 'x' }] })).status).toBe(422);
    }
    expect(prompts).toHaveLength(0);
    await putAgentDraft(env, 'alice', 't1', JSON.stringify({ title: 'First', messages: [] }), null, { title: 'First', message_count: 0 });
    const validKey = env.AGENT_HISTORY_ENCRYPTION_KEY;
    for (const [key, category] of [['', 'missing'], ['invalid', 'invalid_format']] as const) {
      env.AGENT_HISTORY_ENCRYPTION_KEY = key;
      expect(await probeAgentStorage(env)).toMatchObject({ key_self_test: 'fail', key_error: category, read_rpc: 'not_checked' });
      const history = await app.request('/api/admin/agent/threads', { headers: { Authorization: 'Bearer token' } }, env);
      expect(history.status).toBe(503);
      const chat = await request('/api/assist/chat', { message: 'Bonjour', thread_id: 't1' });
      expect(chat.status).toBe(503);
    }
    env.AGENT_HISTORY_ENCRYPTION_KEY = validKey;
    expect(await probeAgentStorage(env)).toMatchObject({ key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'pass' });
    expect((await app.request('/api/admin/agent/threads', { headers: { Authorization: 'Bearer token' } }, env)).status).toBe(200);
    rejectRead = true;
    const failedHistory = await app.request('/api/admin/agent/threads', { headers: { Authorization: 'Bearer token' } }, env);
    expect(failedHistory.status).toBe(503);
    expect(await failedHistory.json()).toMatchObject({ code: 'AGENT_STORAGE_UNAVAILABLE', error: 'Historique indisponible.' });
    expect((await request('/api/assist/chat', { message: 'Bonjour', thread_id: 't1' })).status).toBe(503);
    expect(await probeAgentStorage(env)).toMatchObject({ key_self_test: 'pass', read_rpc: 'fail', read_error: 'upstream' });
    rejectRead = false;
    expect((await request('/api/assist/chat', { message: 'Bonjour', thread_id: 't1' })).status).toBe(200);
    const stream = await request('/api/assist/chat/stream', { message: 'Deuxième', thread_id: 't1' });
    expect(await stream.text()).toContain('event: done');
    expect(prompts[1]).toContain('Buffered reply');
    const png = await sharp({create:{width:4,height:4,channels:3,background:'#c43'}}).png().toBuffer();
    for (const path of ['/api/assist/chat', '/api/assist/chat/stream']) {
      const imageTurn = await request(path, { message: 'Que montre cette image ?', thread_id: 't1', images: [`data:image/png;base64,${png.toString('base64')}`] });
      expect(imageTurn.status).toBe(200);
      if (path.endsWith('/stream')) expect(await imageTurn.text()).toContain('event: done');
      expect(prompts.at(-1)).toContain('data:image/webp;base64,');
    }
    rejectWrite = true;
    const conflict = await request('/api/assist/chat/stream', { message: 'Conflit', thread_id: 't1' });
    const output = await conflict.text();
    expect(output).toContain('event: token'); expect(output).toContain('event: error');
    expect(output.indexOf('event: token')).toBeLessThan(output.indexOf('event: error'));
    expect(output).toContain('AGENT_STORAGE_UNAVAILABLE'); expect(output).not.toContain('event: done');
    expect(errorLog).toHaveBeenCalledWith('[agent-stream-failed]', { phase: 'transcript', code: 'AGENT_STORAGE_UNAVAILABLE' });
    rejectWrite = false;
    rejectAudit = true;
    const audit = await request('/api/assist/chat/stream', { message: 'Synthetic audit case', thread_id: 't1' });
    const auditOutput = await audit.text();
    expect(auditOutput).toContain('event: token'); expect(auditOutput).toContain('event: error');
    expect(auditOutput.indexOf('event: token')).toBeLessThan(auditOutput.indexOf('event: error'));
    expect(auditOutput).toContain('AGENT_AUDIT_UNAVAILABLE'); expect(auditOutput).not.toContain('event: done');
    expect(auditOutput).not.toContain('SYNTHETIC_SECRET_DETAIL');
    expect(errorLog).toHaveBeenCalledWith('[agent-stream-failed]', { phase: 'audit', code: 'AGENT_AUDIT_UNAVAILABLE' });
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('SYNTHETIC_SECRET_DETAIL');
    rejectAudit = false;
    expect((await request('/api/assist/chat', { message: 'image', thread_id: 't1', images: ['data:image/png;base64,AAA='] })).status).toBe(400);
    const legacy = await app.request('/api/assist/transcripts', { headers: { Authorization: 'Bearer token' } }, env);
    expect(legacy.status).toBe(503);
    const wipe = await request('/api/settings/agent-data/delete', { otp: '000000' }); expect(wipe.status).toBe(401);
    expect(r2.get).not.toHaveBeenCalled(); expect(r2.put).not.toHaveBeenCalled(); expect(r2.list).not.toHaveBeenCalled();
  } finally { vi.restoreAllMocks(); await db.close(); }
});
