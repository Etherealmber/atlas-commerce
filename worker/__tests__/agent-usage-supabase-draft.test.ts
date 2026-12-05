import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { AgentQuotaUnavailable, readAgentUsageSummary } from '../lib/agentQuotaSupabase';
import type { Env } from '../env';

it('records isolated, idempotent per-model usage without inventing cached-token values', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    const sql = readFileSync('supabase/agent-usage-draft.sql', 'utf8'); await db.exec(sql); await db.exec(sql);
    const record = async (account: string, id: string, input: number, cached: number | null) => (await db.query<any>('select public.atlas_agent_usage_record($1,$2,$3,$4,$5,$6) as v', [account, id, 'model-a', input, 7, cached])).rows[0].v;
    const id = 'a'.repeat(32);
    expect(await record('tenant:user:47', id, 20, null)).toEqual({ ok: true, replayed: false });
    expect(await record('tenant:user:47', id, 20, null)).toEqual({ ok: true, replayed: true });
    expect(await record('tenant:user:47', id, 21, null)).toEqual({ ok: false, conflict: true });
    expect(await record('tenant:user:48', id, 20, 3)).toEqual({ ok: true, replayed: false });
    const summary = async (account: string) => (await db.query<any>('select public.atlas_agent_usage_summary($1) as v', [account])).rows[0].v;
    expect(await summary('tenant:user:47')).toMatchObject([{ model: 'model-a', calls: 1, input_tokens: 20, output_tokens: 7, cached_tokens: null, cached_unknown_calls: 1 }]);
    expect(await summary('tenant:user:48')).toMatchObject([{ model: 'model-a', calls: 1, cached_tokens: 3, cached_unknown_calls: 0 }]);
    expect(await summary('tenant:user:49')).toEqual([]);
    await expect(record('tenant:user:47', 'b'.repeat(32), 2, 3)).rejects.toThrow();
    const grants = await db.query<any>("select has_table_privilege('service_role','public.atlas_agent_usage_events','select') as direct, has_function_privilege('anon','public.atlas_agent_usage_summary(text)','execute') as anon, has_function_privilege('service_role','public.atlas_agent_usage_summary(text)','execute') as service");
    expect(grants.rows[0]).toEqual({ direct: false, anon: false, service: true });
  } finally { await db.close(); }
});

it('does not silently return a truncated personal usage report', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(readFileSync('supabase/agent-usage-draft.sql', 'utf8'));
    await db.query(`insert into public.atlas_agent_usage_events(account_id, operation_id, model, input_tokens, output_tokens)
      select $1, lpad(to_hex(n),32,'0'), 'model-' || n, 1, 1 from generate_series(1,121) n`, ['user:7']);
    const env={SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test'} as Env;
    const fetcher: typeof fetch = async (_url, init) => {
      const args=JSON.parse(String(init?.body));
      return Response.json((await db.query<any>('select public.atlas_agent_usage_summary($1) v',[args.p_account])).rows[0].v);
    };
    expect((await db.query<any>('select public.atlas_agent_usage_summary($1) v',['user:7'])).rows[0].v).toHaveLength(121);
    await expect(readAgentUsageSummary(env,'user:7',fetcher)).rejects.toBeInstanceOf(AgentQuotaUnavailable);
    await db.query("delete from public.atlas_agent_usage_events where account_id=$1 and model='model-121'",['user:7']);
    expect(await readAgentUsageSummary(env,'user:7',fetcher)).toHaveLength(120);
  } finally { await db.close(); }
});
