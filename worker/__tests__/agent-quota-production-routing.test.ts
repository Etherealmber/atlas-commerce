import { agentHistoryFixture } from './helpers/agentHistoryFixture';
import { putAgentDraft } from '../lib/agentSupabaseDraft';
import { expect,it,vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { registerAssistRoutes } from '../routes/assist';

it('uses verified per-user Supabase status and fails closed without a certified provider bound; admins remain exempt',async()=>{
 const sqlite=new DatabaseSync(':memory:');
 try {
  sqlite.exec("create table app_config(key text primary key, value text, updated_at text);create table app_users(id integer primary key,username text,role text,active integer);insert into app_users values(7,'alice','user',1),(8,'admin','admin',1)");
  const db:any={prepare(sql:string){let args:any[]=[];return {bind(...v:any[]){args=v;return this;},async run(){const result=sqlite.prepare(sql).run(...args);return {success:true,meta:{changes:Number(result.changes)}};},async first(){return sqlite.prepare(sql).get(...args)||null;},async all(){return {success:true,results:sqlite.prepare(sql).all(...args)};}};},async batch(stmts:any[]){return Promise.all(stmts.map(s=>s.run()));}};
  let providerCalls=0,statusCalls=0,dailyUsed=10,dailyReserved=20,offline=false;
  const historyRpc = agentHistoryFixture();
  vi.stubGlobal('fetch',async(url:any,init:any)=>{
   if(String(url).includes('/rest/v1/rpc/')) {
    const history = historyRpc(String(url).split('/').pop()!, JSON.parse(init.body));
    if (history) return history;
    expect(JSON.parse(init.body).p_account).toBe(`deployment:${'a'.repeat(32)}:user:7`);
    if(String(url).includes('atlas_agent_quota_ensure_existing')) return offline ? new Response('unavailable',{status:503}) : Response.json({ok:true,created:false});
    statusCalls++;expect(String(url)).toContain('atlas_agent_quota_status');
    if(offline) return new Response('unavailable',{status:503});
    return Response.json({ok:true,daily_used:dailyUsed,daily_reserved:dailyReserved,weekly_used:30,weekly_reserved:dailyReserved,daily_limit:40000,weekly_limit:200000,daily_resets_at:'2026-12-02T00:00:00Z',weekly_resets_at:'2026-12-07T00:00:00Z'});
   }
   providerCalls++;return Response.json({model:'test-model',usage:{prompt_tokens:10,completion_tokens:5},choices:[{message:{content:'ok'}}]});
  });
  let session={username:'alice',role:'user'};
  const app=new Hono<any>();registerAssistRoutes(app,{authFailReason:async()=> 'ok',sessionUserFromHeader:()=>session,clientIp:()=> 'test',writeAudit:async()=>{}} as any);
  const env:any={ADMIN_USERNAME:'owner',ENVIRONMENT:'production',AGENT_HISTORY_STORAGE:'supabase',AGENT_HISTORY_ENCRYPTION_KEY:btoa(String.fromCharCode(...new Uint8Array(32).fill(42))),AGENT_QUOTA_STORAGE:'supabase',AGENT_QUOTA_EXISTING_USERS:'conservative',AGENT_QUOTA_NAMESPACE:'a'.repeat(32),SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test',DB:db,GROQ_API_KEY:'test'};
  await putAgentDraft(env, 'alice', 'test-thread', JSON.stringify({title:'Test',messages:[]}), null, {title:'Test',message_count:0});
  await putAgentDraft(env, 'admin', 'test-thread', JSON.stringify({title:'Test',messages:[]}), null, {title:'Test',message_count:0});
  const req=(path:string,method='GET',body?:any)=>app.request(path,{method,headers:{Authorization:'Bearer test','Content-Type':'application/json'},...(body?{body:JSON.stringify(path.startsWith('/api/assist/chat') ? {thread_id:'test-thread',...body} : body)}:{})},env);
  const policy=await req('/api/agent/policy');expect(policy.headers.get('Cache-Control')).toBe('no-store');
  expect(await policy.json()).toMatchObject({data:{userId:7,dailyUsed:10,dailyReserved:20,weeklyUsed:30,weeklyReserved:20,isAdmin:false}});
  const compat=await req('/api/agent/usage','POST',{tokens:999999});expect(await compat.json()).toMatchObject({data:{dailyUsed:10,dailyReserved:20,reportedUsageIgnored:true}});
  const buffered=await req('/api/assist/chat','POST',{message:'hello'});expect(buffered.status).toBe(503);expect(await buffered.json()).toMatchObject({code:'AGENT_QUOTA_UNAVAILABLE'});
  const streamed=await (await req('/api/assist/chat/stream','POST',{message:'hello'})).text();expect(streamed).toContain('AGENT_QUOTA_UNAVAILABLE');expect(streamed).not.toContain('event: done');expect(providerCalls).toBe(0);
  dailyUsed=39990;dailyReserved=10;expect((await req('/api/assist/chat','POST',{message:'hello'})).status).toBe(429);expect(providerCalls).toBe(0);
  dailyUsed=0;dailyReserved=0;offline=true;expect((await req('/api/assist/chat','POST',{message:'hello'})).status).toBe(503);expect(providerCalls).toBe(0);offline=false;
  const priorStatusCalls=statusCalls;session={username:'alice',role:'admin'};
  expect((await req('/api/assist/chat','POST',{message:'hello'})).status).toBe(503);expect(providerCalls).toBe(0);expect(statusCalls).toBe(priorStatusCalls);
  session={username:'admin',role:'admin'};
  expect((await req('/api/assist/chat','POST',{message:'hello'})).status).toBe(200);expect(providerCalls).toBe(1);expect(statusCalls).toBe(priorStatusCalls);
  expect(await (await req('/api/agent/policy')).json()).toMatchObject({data:{isAdmin:true,dailyUsed:15,weeklyUsed:15}});
  sqlite.exec("update agent_controls set daily_tokens=1000000, weekly_tokens=1000000 where username='admin'");
  expect((await req('/api/assist/chat','POST',{message:'hello again'})).status).toBe(200);expect(providerCalls).toBe(2);
  expect(await (await req('/api/agent/policy')).json()).toMatchObject({data:{isAdmin:true,dailyUsed:1000015,weeklyUsed:1000015}});
 } finally {vi.unstubAllGlobals();sqlite.close();}
});
