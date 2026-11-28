import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';
import { registerMailboxRoutes } from '../routes/mailbox';
import { registerAssistRoutes } from '../routes/assist';

afterEach(() => vi.unstubAllGlobals());
it('exposes server-confirmed receipt replay only in isolated preview, scoped and without plaintext', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    for (const file of ['supabase/agent-preparation.sql', 'supabase/agent-rpc-draft.sql', 'supabase/agent-operation-receipts-draft.sql']) await db.exec(readFileSync(file, 'utf8'));
    const calls: Record<string, string[]> = {
      atlas_agent_put_with_receipt: ['p_account', 'p_thread', 'p_operation_id', 'p_request_hash', 'p_payload', 'p_expected_version', 'p_summary'],
      atlas_agent_get_write_receipt: ['p_account', 'p_thread', 'p_operation_id'],
      atlas_agent_get: ['p_account', 'p_thread'], atlas_agent_put: ['p_account', 'p_thread', 'p_payload', 'p_expected_version', 'p_summary'],
      atlas_agent_tombstone: ['p_account', 'p_thread'],
    };
    vi.stubGlobal('fetch', vi.fn(async (url: any, options: any) => {
      const name = String(url).split('/').pop()!, args = calls[name]; if (!args) throw new Error('unexpected RPC');
      const body = JSON.parse(options.body);
      return Response.json((await db.query<any>(`select public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) as v`, args.map(k => body[k]))).rows[0].v);
    }));
    const env: any = { ENVIRONMENT: 'agent-storage-test', AGENT_STORAGE_PREVIEW: '1', AGENT_OPERATION_RECEIPTS_PREVIEW: '1', SUPABASE_JOURNAL_URL: 'https://project.supabase.co', SUPABASE_JOURNAL_SECRET_KEY: 'sb_secret_test', AGENT_HISTORY_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(42))) };
    const app = new Hono<any>(); const sessionUserFromHeader = (header: string) => ({ username: header.slice(7), role: 'admin' });
    registerMailboxRoutes(app, { sessionUserFromHeader } as any); registerAssistRoutes(app, { sessionUserFromHeader } as any);
    const request = (path: string, method = 'GET', body?: any, user = 'alice', runtime = env) => app.request(path, { method, headers: { Authorization: `Bearer ${user}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, runtime);
    const root = '/api/admin/agent/threads/t', id = 'a'.repeat(32), body = { title: 'Private', messages: [{ role: 'user', text: 'Secret' }], expected_version: null, operation_id: id };
    expect((await (await request('/api/assist/status')).json() as any).data.agent_history.operation_receipts).toBe('preview-v1');
    const first = await request(root, 'PUT', body); expect(first.status).toBe(200);
    expect((await first.json() as any).data).toMatchObject({ operation_id: id, version: '1', current_version: '1', replayed: false, storage: 'supabase-preview' });
    const retried = await request(root, 'PUT', body); expect((await retried.json() as any).data).toMatchObject({ version: '1', replayed: true });
    expect((await request(root, 'PUT', { ...body, messages: [{ role: 'user', text: 'Other' }] })).status).toBe(409);
    const receipt = await request(`${root}/operations/${id}`); expect(receipt.headers.get('cache-control')).toContain('no-store');
    expect((await receipt.json() as any).data).toMatchObject({ operation_id: id, version: '1', current_version: '1' });
    expect((await request(`${root}/operations/${id}`, 'GET', undefined, 'bob')).status).toBe(404);
    const stored = await db.query<any>('select * from public.atlas_agent_write_receipts'); expect(JSON.stringify(stored.rows)).not.toContain('Secret'); expect(JSON.stringify(stored.rows)).not.toContain('Private');
    const prod = { ...env, ENVIRONMENT: 'production', AGENT_HISTORY_STORAGE: 'supabase' };
    expect((await request(root, 'PUT', body, 'alice', prod)).status).toBe(422);
    expect((await request(`${root}/operations/${id}`, 'GET', undefined, 'alice', prod)).status).toBe(404);
    expect((await request(root, 'DELETE')).status).toBe(200); expect((await request(`${root}/operations/${id}`)).status).toBe(404);
  } finally { await db.close(); }
});
