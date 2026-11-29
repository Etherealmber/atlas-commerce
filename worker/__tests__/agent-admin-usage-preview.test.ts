import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { registerAssistRoutes } from '../routes/assist';

afterEach(()=>vi.unstubAllGlobals());
it('limits isolated admin usage to the server deployment and verifies current role', async () => {
 const db=new PGlite();
 try {
  await db.exec('create role anon; create role authenticated; create role service_role');
  await db.exec(readFileSync('supabase/agent-usage-draft.sql','utf8'));
  const ns='a'.repeat(32),other='b'.repeat(32);
  for(const [account,id,input,cached] of [[`deployment:${ns}:user:7`,'a'.repeat(32),10,null],[`deployment:${ns}:owner`,'b'.repeat(32),20,5],[`deployment:${other}:user:7`,'c'.repeat(32),999,null]] as const) await db.query("select public.atlas_agent_usage_record($1,$2,'model',$3,3,$4)",[account,id,input,cached]);
  let called=0;
  vi.stubGlobal('fetch',async(url:any,init:any)=>{called++;expect(String(url)).toContain('atlas_agent_usage_admin_summary');const body=JSON.parse(init.body);expect(body.p_namespace).toBe(ns);return Response.json((await db.query<any>('select public.atlas_agent_usage_admin_summary($1) v',[body.p_namespace])).rows[0].v);});
  let user='admin',role='owner',valid=true;
  const d1={prepare:()=>({bind:(name:string)=>({first:async()=>name==='alice'?{id:7,role:'user'}:name==='manager'?{id:8,role:'admin'}:null})})};
  const env:any={ENVIRONMENT:'agent-storage-test',AGENT_STORAGE_PREVIEW:'1',AGENT_QUOTA_PREVIEW:'1',AGENT_QUOTA_NAMESPACE:ns,ADMIN_USERNAME:'admin',DB:d1,SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test'};
  const app=new Hono<any>();registerAssistRoutes(app,{authFailReason:async()=>valid?'ok':'bad',sessionUserFromHeader:()=>({username:user,role}),clientIp:()=> 'test'} as any);
  const get=()=>app.request(`/api/agent/quota-preview/admin-usage?namespace=${other}`,{headers:{Authorization:'Bearer test'}},env);
  const result=await get();expect(result.status).toBe(200);expect(result.headers.get('Cache-Control')).toBe('no-store');const data:any=await result.json();
  expect(data.data.usage).toHaveLength(2);expect(data.data.usage).toEqual(expect.arrayContaining([expect.objectContaining({account:'user:7',inputTokens:10,cachedTokens:null,cachedUnknownCalls:1}),expect.objectContaining({account:'owner',inputTokens:20,cachedTokens:5,cachedUnknownCalls:0})]));
  user='manager';role='admin';expect((await get()).status).toBe(200);
  user='alice';role='user';expect((await get()).status).toBe(403);
  role='admin';expect((await get()).status).toBe(503);
  valid=false;expect((await get()).status).toBe(401);expect(called).toBe(2);
  valid=true; user='admin';role='owner';
  await db.query(`insert into public.atlas_agent_usage_events(account_id,operation_id,model,input_tokens,output_tokens)
    select $1,lpad(to_hex(n),32,'0'),'model-'||n,1,1 from generate_series(1,121) n`,[`deployment:${ns}:user:9`]);
  expect((await get()).status).toBe(503); // Never present a truncated report as complete.
  env.ENVIRONMENT='production';expect((await get()).status).toBe(404);
  const grants=(await db.query<any>("select has_function_privilege('authenticated','public.atlas_agent_usage_admin_summary(text)','execute') client,has_function_privilege('service_role','public.atlas_agent_usage_admin_summary(text)','execute') service")).rows[0];expect(grants).toEqual({client:false,service:true});
 } finally { await db.close(); }
});
