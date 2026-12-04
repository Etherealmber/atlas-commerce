import { afterEach, expect, it, vi } from 'vitest';
import worker from '../../experiments/agent-storage/liveProbeWorker';
const token = 'a'.repeat(64);
const env: any = { AGENT_PROBE_TOKEN: token, SUPABASE_JOURNAL_URL: 'https://test.supabase.co', SUPABASE_JOURNAL_SECRET_KEY: 'sb_secret_test', AGENT_HISTORY_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(42))) };
afterEach(() => vi.unstubAllGlobals());
it('denies unauthenticated requests without contacting Supabase', async () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  const response = await worker.fetch(new Request('https://probe.invalid/probe', { method: 'POST' }), env);
  expect(response.status).toBe(404); expect(fetcher).not.toHaveBeenCalled();
});
it('checks encrypted create/read/update/CAS and tombstones only its synthetic thread', async () => {
  let row: any = null; let transcript: any = null; let account = ''; let thread = ''; let deleted = false;
  const fetcher = vi.fn(async (url: any, opts: any) => {
    const name = String(url).split('/').pop(); const body = JSON.parse(opts.body);
    if (name === 'atlas_agent_list') return Response.json([]);
    if (name === 'atlas_agent_get') return Response.json(body.p_thread === 'probe' ? null : row);
    if (name === 'atlas_agent_put') {
      if (row && body.p_expected_version !== row.version) return Response.json({ ok: false, conflict: true });
      account = body.p_account; thread = body.p_thread;
      row = { payload: body.p_payload, version: row ? String(Number(row.version) + 1) : '1' }; return Response.json({ ok: true, version: row.version });
    }
    if (name === 'atlas_agent_transcript_get') return Response.json(transcript);
    if (name === 'atlas_agent_transcript_put') {
      if (!row || transcript) return Response.json({ ok: false, conflict: true });
      transcript = { payload: body.p_payload, version: '1' }; return Response.json({ ok: true, version: '1' });
    }
    if (name === 'atlas_agent_tombstone') { expect(body.p_account).toBe(account); expect(body.p_thread).toBe(thread); row = null; transcript = null; deleted = true; return Response.json({ ok: true }); }
    throw new Error('unexpected');
  }); vi.stubGlobal('fetch', fetcher);
  const response = await worker.fetch(new Request('https://probe.invalid/probe', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }), env);
  const result = await response.json() as any;
  expect(response.status).toBe(200); expect(result.ok).toBe(true); expect(result.checks.update_and_stale_cas).toBe('pass'); expect(result.checks.transcript_and_cas).toBe('pass'); expect(result.checks.concurrent_cas).toBe('pass'); expect(deleted).toBe(true);
  expect(JSON.stringify(result)).not.toContain(token); expect(JSON.stringify(result)).not.toContain('sb_secret_test');
  expect(fetcher.mock.calls.every(([, init]: any) => !String(init.body).includes('synthetic-first'))).toBe(true);
});
it('fails closed on Supabase errors and does not expose upstream details', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('private upstream response', { status: 403 })));
  const response = await worker.fetch(new Request('https://probe.invalid/probe', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }), env);
  const raw = await response.text();
  expect(response.status).toBe(503); expect(raw).not.toContain('private upstream response'); expect(raw).not.toContain('sb_secret_test');
  expect(JSON.parse(raw).checks.synthetic_tombstone).toBe('not_confirmed');
});
