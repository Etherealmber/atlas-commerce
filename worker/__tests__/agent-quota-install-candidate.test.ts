import { expect,it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

it('installs the candidate atomically, protects primitives and refuses any existing quota object',async()=>{
 const db=new PGlite();
 try {
  const sql=readFileSync('supabase/agent-quota-install-candidate.sql','utf8');
  await db.exec('create role anon;create role authenticated;create role service_role');
  await db.exec(sql);
  const account=`deployment:${'a'.repeat(32)}:user:1`, operation='b'.repeat(32);
  const q=async(query:string,args:unknown[]) => (await db.query<any>(query,args)).rows[0].v;
  expect(await q('select public.atlas_agent_quota_ensure_new($1) v',[account])).toMatchObject({ok:true,created:true});
  expect(await q('select public.atlas_agent_quota_reserve_initialized($1,$2,$3) v',[account,operation,500])).toMatchObject({ok:true,status:'reserved'});
  expect(await q('select public.atlas_agent_quota_settle_usage($1,$2,$3,$4,$5,$6) v',[account,operation,'test',100,25,null])).toMatchObject({ok:true});
  expect(await q('select public.atlas_agent_quota_status($1) v',[account])).toMatchObject({ok:true,daily_used:125,weekly_used:125});
  const privileges=(await db.query<any>(`select has_function_privilege('authenticated','public.atlas_agent_quota_status(text)','execute') client,
    has_function_privilege('service_role','public.atlas_agent_quota_reserve(text,text,integer)','execute') bypass,
    has_function_privilege('service_role','public.atlas_agent_quota_settle(text,text,integer)','execute') settle_bypass,
    has_function_privilege('service_role','public.atlas_agent_quota_reserve_initialized(text,text,integer)','execute') server`)).rows[0];
  expect(privileges).toEqual({client:false,bypass:false,settle_bypass:false,server:true});
  await expect(db.exec(sql)).rejects.toThrow(/existing object requires review/);
  await db.exec('rollback');
  expect(await q('select public.atlas_agent_quota_status($1) v',[account])).toMatchObject({ok:true,daily_used:125});
 } finally {await db.close();}
});

it('aborts before creating any tables when an unrelated pre-existing function collides',async()=>{
 const db=new PGlite();
 try {
  await db.exec("create role anon;create role authenticated;create role service_role;create function public.atlas_agent_quota_status() returns int language sql as 'select 42'");
  await expect(db.exec(readFileSync('supabase/agent-quota-install-candidate.sql','utf8'))).rejects.toThrow(/existing object requires review/);
  await db.exec('rollback');
  expect((await db.query<any>("select to_regclass('public.atlas_agent_usage_events') value")).rows[0].value).toBeNull();
  expect((await db.query<any>('select public.atlas_agent_quota_status() value')).rows[0].value).toBe(42);
 } finally {await db.close();}
});
