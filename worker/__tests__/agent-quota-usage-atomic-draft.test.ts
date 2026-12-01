import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

it('settles quota and records provider usage in one transaction', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role');
    for (const file of ['agent-usage-draft.sql', 'agent-quota-reservations-draft.sql', 'agent-quota-usage-atomic-draft.sql']) {
      const sql = readFileSync(`supabase/${file}`, 'utf8'); await db.exec(sql); await db.exec(sql);
    }
    const account = 'tenant:user:47', id = 'a'.repeat(32);
    const reserve = async (op: string) => (await db.query<any>('select public.atlas_agent_quota_reserve($1,$2,100) as v', [account, op])).rows[0].v;
    const settle = async (op: string, model: string, input: number, output: number, cached: number | null) => (await db.query<any>('select public.atlas_agent_quota_settle_usage($1,$2,$3,$4,$5,$6) as v', [account, op, model, input, output, cached])).rows[0].v;
    await reserve(id);
    await expect(settle(id, 'model', 20, 7, 21)).rejects.toThrow();
    const before = await db.query<any>('select status from public.atlas_agent_quota_reservations where operation_id=$1', [id]);
    expect(before.rows[0].status).toBe('reserved');
    await db.exec(readFileSync('supabase/agent-usage-draft.sql', 'utf8'));
    await db.exec('set role service_role');
    await expect(db.query('select public.atlas_agent_usage_record($1,$2,$3,$4,$5,$6)',[account,id,'model',20,7,null])).rejects.toThrow(/permission denied/i);
    expect(await settle(id, 'model', 20, 7, null)).toEqual({ ok: true, replayed: false });
    await db.exec('reset role');
    expect(await settle(id, 'model', 20, 7, null)).toEqual({ ok: true, replayed: true });
    await expect(settle(id, 'other-model', 20, 7, null)).rejects.toThrow();
    const result = await db.query<any>("select used::int, reserved::int from public.atlas_agent_quota_periods where account_id=$1 and kind='day'", [account]);
    expect(result.rows[0]).toEqual({ used: 27, reserved: 0 });
    const summary = await db.query<any>('select public.atlas_agent_usage_summary($1) as v', [account]);
    expect(summary.rows[0].v).toMatchObject([{ calls: 1, input_tokens: 20, output_tokens: 7, cached_tokens: null }]);
    const id2 = 'b'.repeat(32); await reserve(id2);
    expect(await settle(id2, 'model', 100, 1, null)).toMatchObject({ ok: false, exceeds_reservation: true });
    expect((await db.query<any>('select status from public.atlas_agent_quota_reservations where operation_id=$1', [id2])).rows[0].status).toBe('reserved');
    const grants = await db.query<any>("select has_function_privilege('anon','public.atlas_agent_quota_settle_usage(text,text,text,integer,integer,integer)','execute') as anon, has_function_privilege('service_role','public.atlas_agent_quota_settle_usage(text,text,text,integer,integer,integer)','execute') as service");
    expect(grants.rows[0]).toEqual({ anon: false, service: true });
  } finally { await db.close(); }
});
