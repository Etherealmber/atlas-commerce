import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

it('returns initialized UTC quota and separately shows in-flight holds', async () => {
 const db=new PGlite();
 try {
  await db.exec('create role anon; create role authenticated; create role service_role');
  for (const f of ['agent-quota-reservations-draft.sql','agent-quota-cutover-draft.sql','agent-quota-status-draft.sql']) { const sql=readFileSync(`supabase/${f}`,'utf8'); await db.exec(sql); await db.exec(sql); }
  const status=async (a:string)=>(await db.query<any>('select public.atlas_agent_quota_status($1) v',[a])).rows[0].v;
  expect(await status('user:1')).toEqual({ok:false,not_initialized:true});
  await db.query("select public.atlas_agent_quota_initialize('user:1',(now() at time zone 'UTC')::date,date_trunc('week',now() at time zone 'UTC')::date,123,500)");
  await db.query("select public.atlas_agent_quota_reserve_initialized('user:1',$1,200)",['a'.repeat(32)]);
  expect(await status('user:1')).toMatchObject({ok:true,daily_used:123,daily_reserved:200,weekly_used:500,weekly_reserved:200,daily_limit:40000,weekly_limit:200000});
  expect(await status('user:2')).toMatchObject({ok:false,not_initialized:true});
  const grants=(await db.query<any>("select has_function_privilege('anon','public.atlas_agent_quota_status(text)','execute') anon,has_function_privilege('authenticated','public.atlas_agent_quota_status(text)','execute') client,has_function_privilege('service_role','public.atlas_agent_quota_status(text)','execute') service")).rows[0];
  expect(grants).toEqual({anon:false,client:false,service:true});
 } finally { await db.close(); }
});
