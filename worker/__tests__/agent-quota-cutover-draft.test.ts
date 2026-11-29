import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

it('initializes frozen legacy counters once and refuses uninitialized reservations', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role');
    for (const file of ['agent-quota-reservations-draft.sql', 'agent-quota-cutover-draft.sql']) {
      const sql = readFileSync(`supabase/${file}`, 'utf8'); await db.exec(sql); await db.exec(sql);
    }
    const date = (await db.query<any>("select (now() at time zone 'UTC')::date::text d, date_trunc('week',now() at time zone 'UTC')::date::text w")).rows[0];
    const seed = async (day: string, n: number) => (await db.query<any>('select public.atlas_agent_quota_initialize($1,$2,$3,$4,$5) as v',['user:42',day,date.w,n,190000])).rows[0].v;
    const reserve = async (n: number) => (await db.query<any>('select public.atlas_agent_quota_reserve_initialized($1,$2,$3) as v',['user:42','a'.repeat(32),n])).rows[0].v;
    expect(await reserve(1)).toMatchObject({ok:false,not_initialized:true});
    expect(await seed('2000-01-01', 39000)).toMatchObject({ok:false,stale_snapshot:true});
    expect(await seed(date.d,39000)).toMatchObject({ok:true,replayed:false});
    expect(await seed(date.d,39000)).toMatchObject({ok:true,replayed:true});
    expect(await seed(date.d,0)).toMatchObject({ok:false,conflict:true});
    expect(await reserve(1001)).toMatchObject({ok:false,quota_exceeded:true});
    expect(await reserve(1000)).toMatchObject({ok:true});
    const rows = (await db.query<any>("select kind,used::int,reserved::int from public.atlas_agent_quota_periods where account_id='user:42' order by kind")).rows;
    expect(rows).toEqual([{kind:'day',used:39000,reserved:1000},{kind:'week',used:190000,reserved:1000}]);
    // Reapplying an older draft must not reopen the uninitialized entry point.
    await db.exec(readFileSync('supabase/agent-quota-reservations-draft.sql', 'utf8'));
    const grants = (await db.query<any>("select has_function_privilege('service_role','public.atlas_agent_quota_reserve(text,text,integer)','execute') as old, has_function_privilege('service_role','public.atlas_agent_quota_settle(text,text,integer)','execute') as direct_settle, has_function_privilege('service_role','public.atlas_agent_quota_reserve_initialized(text,text,integer)','execute') as guarded, has_function_privilege('authenticated','public.atlas_agent_quota_initialize(text,date,date,bigint,bigint)','execute') as client")).rows[0];
    expect(grants).toEqual({old:false,direct_settle:false,guarded:true,client:false});
    await db.exec('set role service_role');
    expect((await db.query<any>('select public.atlas_agent_quota_reserve_initialized($1,$2,1) v',['new:user','f'.repeat(32)])).rows[0].v).toMatchObject({ok:false,not_initialized:true});
    await expect(db.query('select public.atlas_agent_quota_reserve($1,$2,1)',['new:user','f'.repeat(32)])).rejects.toThrow(/permission denied/i);
    await expect(db.query('select public.atlas_agent_quota_settle($1,$2,0)',['user:42','a'.repeat(32)])).rejects.toThrow(/permission denied/i);
    await db.exec('reset role');
  } finally { await db.close(); }
});
