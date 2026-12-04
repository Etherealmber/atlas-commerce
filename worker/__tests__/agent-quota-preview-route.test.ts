import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { registerAssistRoutes } from '../routes/assist';
import { resolveAgentQuotaIdentity } from '../lib/agentQuotaIdentity';

afterEach(()=>vi.unstubAllGlobals());
it('serves only the authenticated identity from the isolated Supabase quota preview', async () => {
 const db=new PGlite();
 try {
  await db.exec('create role anon; create role authenticated; create role service_role');
  for(const f of ['agent-usage-draft.sql','agent-quota-reservations-draft.sql','agent-quota-cutover-draft.sql','agent-quota-status-draft.sql']) await db.exec(readFileSync(`supabase/${f}`,'utf8'));
  const namespace='a'.repeat(32), alice=`deployment:${namespace}:user:47`, owner=`deployment:${namespace}:owner`;
  for(const account of [alice,owner]) await db.query("select public.atlas_agent_quota_initialize($1,(now() at time zone 'UTC')::date,date_trunc('week',now() at time zone 'UTC')::date,12,34)",[account]);
  await db.query("select public.atlas_agent_usage_record($1,$2,'model',11,2,null)",[alice,'b'.repeat(32)]);
  let seen:string[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:any,init:any)=>{
   const name=String(url).split('/').pop(); const b=JSON.parse(init.body);seen.push(b.p_account);
   if(name!=='atlas_agent_quota_status'&&name!=='atlas_agent_usage_summary') throw Error('unexpected');
   return Response.json((await db.query<any>(`select public.${name}($1) v`,[b.p_account])).rows[0].v);
  }));
  let user='alice',role='user',valid=true;
  const d1={prepare(){return {bind(name:string){return {async first(){return name==='alice'?{id:47,role:'user'}:name==='bob'?{id:48,role:'stock'}:null;}};}};}};
  const env:any={ENVIRONMENT:'agent-storage-test',AGENT_STORAGE_PREVIEW:'1',AGENT_QUOTA_PREVIEW:'1',AGENT_QUOTA_NAMESPACE:namespace,ADMIN_USERNAME:'admin',DB:d1,SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test'};
  const app=new Hono<any>();registerAssistRoutes(app,{authFailReason:async()=>valid?'ok':'bad',sessionUserFromHeader:()=>({username:user,role}),clientIp:()=> 'test'} as any);
  const get=()=>app.request('/api/agent/quota-preview?account=user:48',{headers:{Authorization:'Bearer token'}},env);
  const response=await get(), data:any=await response.json();
  expect(response.status).toBe(200);expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(data.data).toMatchObject({userId:47,status:{dailyUsed:12,weeklyUsed:34},usage:[{model:'model',inputTokens:11,cachedTokens:null}]});
  expect(seen).toEqual([alice,alice]);
  user='admin';role='owner';seen=[];expect((await get()).status).toBe(200);expect(seen).toEqual([owner,owner]);
  user='bob';role='user';seen=[];expect((await get()).status).toBe(503);expect(seen).toEqual([]);
  valid=false;expect((await get()).status).toBe(401);valid=true;
  env.ENVIRONMENT='production';expect((await get()).status).toBe(404);
  env.ENVIRONMENT='agent-storage-test';env.AGENT_QUOTA_PREVIEW='0';expect((await get()).status).toBe(404);
  await expect(resolveAgentQuotaIdentity(env,{username:'not-owner',role:'owner'})).rejects.toThrow();
 } finally { await db.close(); }
});
