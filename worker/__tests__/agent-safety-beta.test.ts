import { expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { registerAssistRoutes } from '../routes/assist';

it('meters classifier, suspends on explicit result, fails closed on malformed output, and lets an admin restore a non-admin', async()=>{
 const sqlite=new DatabaseSync(':memory:');
 try {
  sqlite.exec("create table app_users(id integer primary key,username text,role text,active integer);insert into app_users values(7,'alice','user',1),(8,'admin','admin',1)");
  const db:any={prepare(sql:string){let args:any[]=[];return {bind(...v:any[]){args=v;return this;},async run(){const r=sqlite.prepare(sql).run(...args);return {success:true,meta:{changes:Number(r.changes)}};},async first(){return sqlite.prepare(sql).get(...args)||null;},async all(){return {success:true,results:sqlite.prepare(sql).all(...args)};}};},async batch(stmts:any[]){return Promise.all(stmts.map(s=>s.run()));}};
  let answer='SUSPEND', providerCalls=0, settled=0;
  vi.stubGlobal('fetch',async(url:any,init:any)=>{
   const path=String(url);
   if(path.includes('atlas_agent_quota_status')) return Response.json({ok:true,daily_used:0,daily_reserved:0,weekly_used:0,weekly_reserved:0,daily_limit:40000,weekly_limit:200000,daily_resets_at:'2026-12-02T00:00:00Z',weekly_resets_at:'2026-12-07T00:00:00Z'});
   if(path.includes('atlas_agent_quota_reserve_initialized')) return Response.json({ok:true,replayed:false,status:'reserved'});
   if(path.includes('atlas_agent_quota_settle_usage')) {settled++;return Response.json({ok:true,replayed:false});}
   providerCalls++;const b=JSON.parse(init.body);expect(b.model).toBe('openai/gpt-oss-safeguard-20b');
   return Response.json({model:b.model,usage:{prompt_tokens:100,completion_tokens:1},choices:[{message:{content:answer}}]});
  });
  let session={username:'alice',role:'user'}; const audits:any[]=[];
  const app=new Hono<any>();registerAssistRoutes(app,{authFailReason:async()=> 'ok',sessionUserFromHeader:()=>session,clientIp:()=> 'test',requireOwnerOrAdmin:async()=>session.role==='admin'?{ok:true}:{ok:false,response:new Response('',{status:403})},writeAudit:async(_db:any,entry:any)=>{audits.push(entry);}} as any);
  const env:any={ADMIN_USERNAME:'owner',ENVIRONMENT:'production',AGENT_QUOTA_STORAGE:'supabase',AGENT_QUOTA_ESTIMATION:'beta',AGENT_SAFETY_MODERATION:'beta',AGENT_QUOTA_NAMESPACE:'a'.repeat(32),SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test',DB:db,GROQ_API_KEY:'test'};
  const req=(path:string,method='POST',body:any={message:'message for classification'})=>app.request(path,{method,headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify(body)},env);
  const blocked=await req('/api/assist/chat');expect(blocked.status).toBe(403);expect(await blocked.json()).toMatchObject({code:'AGENT_BLOCKED'});
  expect(providerCalls).toBe(1);expect(settled).toBe(1);expect(audits[0]).toMatchObject({detail:'ai_safety_beta'});expect(JSON.stringify(audits)).not.toContain('message for classification');
  expect((await req('/api/assist/chat/stream')).status).toBe(403);expect(providerCalls).toBe(1);
  session={username:'admin',role:'admin'};
  expect((await req('/api/admin/agent-access','POST',{username:'alice',action:'block'})).status).toBe(403);
  expect((await req('/api/admin/agent-access','POST',{username:'admin',action:'restore'})).status).toBe(403);
  expect((await req('/api/admin/agent-access','POST',{username:'alice',action:'restore'})).status).toBe(200);
  session={username:'alice',role:'user'};answer='ambiguous';
  const unavailable=await req('/api/assist/chat/stream');expect(unavailable.status).toBe(503);expect(await unavailable.json()).toMatchObject({code:'AGENT_SAFETY_UNAVAILABLE'});
  expect(sqlite.prepare("select blocked from agent_controls where username='alice'").get()).toMatchObject({blocked:0});expect(settled).toBe(2);
 } finally {vi.unstubAllGlobals();sqlite.close();}
});

it('uses the installed fake Postgres quota ledger across a real safety route, suspension, restore and exhaustion', async()=>{
 const {PGlite}=await import('@electric-sql/pglite');
 const {readFileSync}=await import('node:fs');
 const pg=new PGlite(), sqlite=new DatabaseSync(':memory:');
 try {
  await pg.exec('create role anon;create role authenticated;create role service_role');
  await pg.exec(readFileSync('supabase/agent-quota-install-candidate.sql','utf8'));
  await pg.exec(readFileSync('supabase/agent-quota-beta-overrun.sql','utf8'));
  const account=`deployment:${'a'.repeat(32)}:user:7`;
  await pg.query('select public.atlas_agent_quota_ensure_new($1)',[account]);
  sqlite.exec("create table app_users(id integer primary key,username text,role text,active integer);insert into app_users values(7,'alice','user',1),(8,'admin','admin',1)");
  const db:any={prepare(sql:string){let args:any[]=[];return {bind(...v:any[]){args=v;return this;},async run(){const r=sqlite.prepare(sql).run(...args);return {success:true,meta:{changes:Number(r.changes)}};},async first(){return sqlite.prepare(sql).get(...args)||null;},async all(){return {success:true,results:sqlite.prepare(sql).all(...args)};}};},async batch(stmts:any[]){return Promise.all(stmts.map(s=>s.run()));}};
  let calls=0; const rpcArgs:Record<string,string[]>={atlas_agent_quota_status:['p_account'],atlas_agent_quota_reserve_initialized:['p_account','p_operation','p_amount'],atlas_agent_quota_settle_usage:['p_account','p_operation','p_model','p_input','p_output','p_cached']};
  vi.stubGlobal('fetch',async(url:any,init:any)=>{
   if(String(url).includes('/rest/v1/rpc/')) {
    const name=String(url).split('/').pop()!; if (!rpcArgs[name]) throw Error('unexpected RPC');
    const body=JSON.parse(init.body),args=rpcArgs[name].map(k=>body[k]);
    const result=await pg.query<any>(`select public.${name}(${args.map((_,i)=>`$${i+1}`).join(',')}) v`,args);
    return Response.json(result.rows[0].v);
   }
   calls++;const body=JSON.parse(init.body);expect(body.model).toBe('openai/gpt-oss-safeguard-20b');
   return Response.json({model:body.model,usage:{prompt_tokens:120,completion_tokens:5},choices:[{message:{content:'SUSPEND'}}]});
  });
  let session={username:'alice',role:'user'};
  const app=new Hono<any>();registerAssistRoutes(app,{authFailReason:async()=> 'ok',sessionUserFromHeader:()=>session,clientIp:()=> 'test',requireOwnerOrAdmin:async()=>({ok:true}),writeAudit:async()=>{}} as any);
  const env:any={ADMIN_USERNAME:'owner',ENVIRONMENT:'production',AGENT_QUOTA_STORAGE:'supabase',AGENT_QUOTA_ESTIMATION:'beta',AGENT_SAFETY_MODERATION:'beta',AGENT_QUOTA_NAMESPACE:'a'.repeat(32),SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test',DB:db,GROQ_API_KEY:'test'};
  const request=(path:string,body:any)=>app.request(path,{method:'POST',headers:{Authorization:'Bearer token','Content-Type':'application/json'},body:JSON.stringify(body)},env);
  expect((await request('/api/assist/chat',{message:'synthetic input'})).status).toBe(403);
  const status=async()=>(await pg.query<any>('select public.atlas_agent_quota_status($1) v',[account])).rows[0].v;
  expect(await status()).toMatchObject({daily_used:125,weekly_used:125,daily_reserved:0});
  session={username:'admin',role:'admin'};
  expect((await request('/api/admin/agent-access',{username:'alice',action:'restore'})).status).toBe(200);
  session={username:'alice',role:'user'};
  await pg.query("update public.atlas_agent_quota_periods set used=40000 where account_id=$1 and kind='day'",[account]);
  const denied=await request('/api/assist/chat',{message:'synthetic input'});expect(denied.status).toBe(429);expect(calls).toBe(1);
  expect(await status()).toMatchObject({daily_used:40000,weekly_used:125,daily_reserved:0});
 } finally {vi.unstubAllGlobals();sqlite.close();await pg.close();}
});
