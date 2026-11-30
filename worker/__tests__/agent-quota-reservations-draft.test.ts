import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

it('reserves both UTC windows, enforces both limits, and never releases unknown calls', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    const sql = readFileSync('supabase/agent-quota-reservations-draft.sql', 'utf8'); await db.exec(sql); await db.exec(sql);
    const call = async (fn: string, account: string, operation: string, amount: number) => (await db.query<any>(`select public.${fn}($1,$2,$3) as v`, [account, operation, amount])).rows[0].v;
    const reserve = (a: string, id: string, n: number) => call('atlas_agent_quota_reserve', a, id, n);
    const settle = (a: string, id: string, n: number) => call('atlas_agent_quota_settle', a, id, n);
    const a = 'tenant:user:47', id = 'a'.repeat(32), other = 'b'.repeat(32);
    expect(await reserve(a, id, 39000)).toMatchObject({ ok: true, replayed: false });
    expect(await reserve(a, id, 39000)).toMatchObject({ ok: true, replayed: true });
    expect(await reserve(a, id, 38000)).toMatchObject({ ok: false, conflict: true });
    expect(await reserve(a, other, 1001)).toMatchObject({ ok: false, quota_exceeded: true });
    expect(await reserve('tenant:user:48', other, 1001)).toMatchObject({ ok: true });
    expect(await settle(a, id, 39001)).toMatchObject({ ok: false, exceeds_reservation: true });
    expect(await reserve(a, other, 1001)).toMatchObject({ ok: false, quota_exceeded: true });
    expect(await settle(a, id, 1000)).toMatchObject({ ok: true, replayed: false });
    expect(await settle(a, id, 1000)).toMatchObject({ ok: true, replayed: true });
    expect(await settle(a, id, 900)).toMatchObject({ ok: false, conflict: true });
    expect(await reserve(a, other, 39000)).toMatchObject({ ok: true });
    const counts = await db.query<any>("select kind, used::int, reserved::int from public.atlas_agent_quota_periods where account_id=$1 order by kind", [a]);
    expect(counts.rows).toEqual([{ kind: 'day', used: 1000, reserved: 39000 }, { kind: 'week', used: 1000, reserved: 39000 }]);
    await db.query("update public.atlas_agent_quota_periods set used=199999, reserved=0 where account_id=$1 and kind='week'", [a]);
    await db.query("update public.atlas_agent_quota_periods set used=0, reserved=0 where account_id=$1 and kind='day'", [a]);
    expect(await reserve(a, 'c'.repeat(32), 2)).toMatchObject({ ok: false, quota_exceeded: true });
    const attempts = await Promise.all([reserve('tenant:user:99', 'd'.repeat(32), 30000), reserve('tenant:user:99', 'e'.repeat(32), 30000)]);
    expect(attempts.filter(r => r.ok)).toHaveLength(1);
    expect(attempts.filter(r => r.quota_exceeded)).toHaveLength(1);
    const grants = await db.query<any>("select has_table_privilege('service_role','public.atlas_agent_quota_reservations','select') as direct, has_function_privilege('anon','public.atlas_agent_quota_reserve(text,text,integer)','execute') as anon, has_function_privilege('service_role','public.atlas_agent_quota_reserve(text,text,integer)','execute') as service");
    expect(grants.rows[0]).toEqual({ direct: false, anon: false, service: false });
  } finally { await db.close(); }
});

it('carries unresolved reservations across UTC rollover and charges both periods on settlement',async()=>{
 const db=new PGlite();
 try {
  await db.exec('create role anon;create role authenticated;create role service_role');
  for(const f of ['agent-quota-reservations-draft.sql','agent-quota-cutover-draft.sql','agent-quota-status-draft.sql']) await db.exec(readFileSync(`supabase/${f}`,'utf8'));
  const account='user:77',id='d'.repeat(32),other='e'.repeat(32);
  await db.query("select public.atlas_agent_quota_initialize($1,(now() at time zone 'UTC')::date,date_trunc('week',now() at time zone 'UTC')::date,0,0)",[account]);
  expect((await db.query<any>('select public.atlas_agent_quota_reserve_initialized($1,$2,39000) v',[account,id])).rows[0].v.ok).toBe(true);
  // Simulate a request begun in the previous UTC day and week but still in flight.
  await db.query("update public.atlas_agent_quota_periods set period_start=period_start-7 where account_id=$1",[account]);
  await db.query("update public.atlas_agent_quota_reservations set day_start=day_start-7,week_start=week_start-7 where account_id=$1",[account]);
  const status=async()=>(await db.query<any>('select public.atlas_agent_quota_status($1) v',[account])).rows[0].v;
  expect(await status()).toMatchObject({daily_used:0,weekly_used:0,daily_reserved:39000,weekly_reserved:39000});
  expect((await db.query<any>('select public.atlas_agent_quota_reserve_initialized($1,$2,1001) v',[account,other])).rows[0].v).toMatchObject({ok:false,quota_exceeded:true});
  expect((await db.query<any>('select public.atlas_agent_quota_settle($1,$2,1000) v',[account,id])).rows[0].v).toMatchObject({ok:true,replayed:false});
  expect(await status()).toMatchObject({daily_used:1000,weekly_used:1000,daily_reserved:0,weekly_reserved:0});
  const rows=(await db.query<any>('select kind,used::int,reserved::int from public.atlas_agent_quota_periods where account_id=$1 order by kind,period_start',[account])).rows;
  expect(rows).toEqual([{kind:'day',used:1000,reserved:0},{kind:'day',used:1000,reserved:0},{kind:'week',used:1000,reserved:0},{kind:'week',used:1000,reserved:0}]);
  expect((await db.query<any>('select public.atlas_agent_quota_settle($1,$2,1000) v',[account,id])).rows[0].v).toMatchObject({ok:true,replayed:true});
  expect(await status()).toMatchObject({daily_used:1000,weekly_used:1000});
 } finally {await db.close();}
});
