import { expect,it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { provisionNewAgentQuota } from '../lib/agentQuotaSupabase';

it('creates a fresh quota once, never resets counters, and refuses orphaned records',async()=>{
 const db=new PGlite();
 try {
  await db.exec('create role anon;create role authenticated;create role service_role');
  for(const file of ['agent-quota-reservations-draft.sql','agent-quota-cutover-draft.sql','agent-quota-provisioning-draft.sql']) await db.exec(readFileSync(`supabase/${file}`,'utf8'));
  const namespace='a'.repeat(32),account=`deployment:${namespace}:user:7`;
  const env:any={AGENT_QUOTA_NAMESPACE:namespace,SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test'};
  const fetcher:typeof fetch=async(_url,init)=>Response.json((await db.query<any>('select public.atlas_agent_quota_ensure_new($1) v',[JSON.parse(String(init?.body)).p_account])).rows[0].v);
  await Promise.all([provisionNewAgentQuota(env,7,fetcher),provisionNewAgentQuota(env,7,fetcher)]);
  expect((await db.query<any>('select count(*)::int n from public.atlas_agent_quota_initializations where account_id=$1',[account])).rows[0].n).toBe(1);
  await db.query("update public.atlas_agent_quota_periods set used=77 where account_id=$1",[account]);
  await provisionNewAgentQuota(env,7,fetcher);
  expect((await db.query<any>('select used::int from public.atlas_agent_quota_periods where account_id=$1',[account])).rows.map(r=>r.used)).toEqual([77,77]);
  const orphan=`deployment:${namespace}:user:8`;
  await db.query("insert into public.atlas_agent_quota_periods(account_id,kind,period_start) values($1,'day',current_date)",[orphan]);
  await expect(provisionNewAgentQuota(env,8,fetcher)).rejects.toThrow();
  await expect(provisionNewAgentQuota(env,0,fetcher)).rejects.toThrow();
  const grants=(await db.query<any>("select has_function_privilege('authenticated','public.atlas_agent_quota_ensure_new(text)','execute') client,has_function_privilege('service_role','public.atlas_agent_quota_ensure_new(text)','execute') server")).rows[0];
  expect(grants).toEqual({client:false,server:true});
 } finally {await db.close();}
});
