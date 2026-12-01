import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { AgentQuotaExceeded, AgentQuotaUnavailable, quotaAccountForUserId, withAgentQuotaReservation } from '../lib/agentQuotaSupabase';
import type { Env } from '../env';

it('dispatches only after a fresh reservation, and holds uncertain calls', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role');
    for (const name of ['agent-usage-draft.sql', 'agent-quota-reservations-draft.sql', 'agent-quota-usage-atomic-draft.sql', 'agent-quota-cutover-draft.sql']) await db.exec(readFileSync(`supabase/${name}`, 'utf8'));
    const env = { SUPABASE_JOURNAL_URL: 'https://example.supabase.co', SUPABASE_JOURNAL_SECRET_KEY: 'sb_secret_test' } as Env;
    const fetcher: typeof fetch = async (url, init) => {
      const name = String(url).split('/').pop(); const body = JSON.parse(String(init?.body));
      const args = name === 'atlas_agent_quota_reserve_initialized' ? [body.p_account, body.p_operation, body.p_amount] : [body.p_account, body.p_operation, body.p_model, body.p_input, body.p_output, body.p_cached];
      const placeholders = args.map((_, i) => `$${i + 1}`).join(',');
      const result = await db.query<any>(`select public.${name}(${placeholders}) as v`, args);
      return Response.json(result.rows[0].v);
    };
    const account = quotaAccountForUserId(42);
    await db.query("select public.atlas_agent_quota_initialize($1,(now() at time zone 'UTC')::date,date_trunc('week',now() at time zone 'UTC')::date,0,0)", [account]);
    expect(account).toBe('user:42'); expect(() => quotaAccountForUserId(null)).toThrow();
    let calls = 0;
    const dispatch = async () => { calls++; return { value: 'answer', usage: { model: 'model', input: 100, output: 20, cached: null } }; };
    const base = { env, account, maximum: 40000, dispatch, fetcher };
    const id = 'a'.repeat(32);
    expect(await withAgentQuotaReservation({ ...base, operation: id })).toBe('answer');
    await expect(withAgentQuotaReservation({ ...base, operation: id })).rejects.toBeInstanceOf(AgentQuotaUnavailable);
    expect(calls).toBe(1);
    await expect(withAgentQuotaReservation({ ...base, operation: 'b'.repeat(32), maximum: 40000 })).rejects.toBeInstanceOf(AgentQuotaExceeded);
    expect(calls).toBe(1);
    await expect(withAgentQuotaReservation({ ...base, operation: 'c'.repeat(32), maximum: 100, dispatch: async () => { throw new Error('ambiguous'); } })).rejects.toThrow('ambiguous');
    expect((await db.query<any>("select reserved::int from public.atlas_agent_quota_periods where account_id=$1 and kind='day'", [account])).rows[0].reserved).toBe(100);
    await expect(withAgentQuotaReservation({ ...base, operation: 'd'.repeat(32), maximum: 200, dispatch: async () => ({ value: 'bad', usage: { model: 'm', input: 100, output: 1, cached: 101 } }) })).rejects.toBeInstanceOf(AgentQuotaUnavailable);
    expect((await db.query<any>("select reserved::int from public.atlas_agent_quota_periods where account_id=$1 and kind='day'", [account])).rows[0].reserved).toBe(300);
    await expect(withAgentQuotaReservation({ ...base, operation: 'e'.repeat(32), fetcher: async () => { throw new Error('network'); } })).rejects.toBeInstanceOf(AgentQuotaUnavailable);
    expect(calls).toBe(1);
  } finally { await db.close(); }
});
