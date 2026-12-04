import { expect,it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { provisionExistingAgentQuota,provisionNewAgentQuota } from '../lib/agentQuotaSupabase';

it('initializes existing users conservatively without resetting new or existing accounts',async()=>{
 const db=new PGlite();
 try {
  await db.exec('create role anon;create role authenticated;create role service_role');
  for(const file of ['agent-quota-reservations-draft.sql','agent-quota-cutover-draft.sql','agent-quota-provisioning-draft.sql','agent-quota-existing-users-draft.sql']) await db.exec(readFileSync(`supabase/${file}`,'utf8'));
  const namespace='a'.repeat(32),env:any={AGENT_QUOTA_NAMESPACE:namespace,SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test'};
  const fetcher:typeof fetch=async(url,init)=>{
   const fn=String(url).endsWith('atlas_agent_quota_ensure_new')?'atlas_agent_quota_ensure_new':'atlas_agent_quota_ensure_existing';
   return Response.json((await db.query<any>(`select public.${fn}($1) v`,[JSON.parse(String(init?.body)).p_account])).rows[0].v);
  };
  await Promise.all([provisionExistingAgentQuota(env,7,fetcher),provisionExistingAgentQuota(env,7,fetcher)]);
  const account=`deployment:${namespace}:user:7`;
  expect((await db.query<any>('select kind,used::int from public.atlas_agent_quota_periods where account_id=$1 order by kind',[account])).rows).toEqual([{kind:'day',used:40000},{kind:'week',used:200000}]);
  await db.query('update public.atlas_agent_quota_periods set used=77 where account_id=$1',[account]);
  await provisionExistingAgentQuota(env,7,fetcher);
  expect((await db.query<any>('select used::int from public.atlas_agent_quota_periods where account_id=$1',[account])).rows.map(x=>x.used)).toEqual([77,77]);
  await provisionNewAgentQuota(env,8,fetcher);await provisionExistingAgentQuota(env,8,fetcher);
  expect((await db.query<any>('select used::int from public.atlas_agent_quota_periods where account_id=$1',[`deployment:${namespace}:user:8`])).rows.map(x=>x.used)).toEqual([0,0]);
  await db.query("insert into public.atlas_agent_quota_periods(account_id,kind,period_start) values($1,'day',current_date)",[`deployment:${namespace}:user:9`]);
  await expect(provisionExistingAgentQuota(env,9,fetcher)).rejects.toThrow();
  const grants=(await db.query<any>("select has_function_privilege('authenticated','public.atlas_agent_quota_ensure_existing(text)','execute') client,has_function_privilege('service_role','public.atlas_agent_quota_ensure_existing(text)','execute') server")).rows[0];
  expect(grants).toEqual({client:false,server:true});
 } finally {await db.close();}
});
