import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { registerAssistRoutes } from '../routes/assist';
import { putAgentDraft } from '../lib/agentSupabaseDraft';
import { createAgentQuotaRoundGuard } from '../lib/agentQuotaRoundGuard';

afterEach(()=>vi.unstubAllGlobals());
it('uses server-derived quota reservation on isolated buffered and streaming chat', async () => {
 const pg=new PGlite();
 try {
  await pg.exec('create role anon; create role authenticated; create role service_role');
  for(const file of ['agent-preparation.sql','agent-rpc-draft.sql','agent-usage-draft.sql','agent-quota-reservations-draft.sql','agent-quota-usage-atomic-draft.sql','agent-quota-cutover-draft.sql']) await pg.exec(readFileSync(`supabase/${file}`,'utf8'));
  const namespace='a'.repeat(32), account=`deployment:${namespace}:owner`;
  await pg.query("select public.atlas_agent_quota_initialize($1,(now() at time zone 'UTC')::date,date_trunc('week',now() at time zone 'UTC')::date,0,0)",[account]);
  let calls=0; let failSettlement=false;
  const fetcher=vi.fn(async(url:any,init:any)=>{
   const address=String(url),b=JSON.parse(init.body);
   if(address.startsWith('https://test.supabase.co/rest/v1/rpc/')){
    const name=address.split('/').pop()!;
    const args:Record<string,any[]>={
     atlas_agent_put:[b.p_account,b.p_thread,b.p_payload,b.p_expected_version,b.p_summary], atlas_agent_get:[b.p_account,b.p_thread],
     atlas_agent_transcript_get:[b.p_account,b.p_thread], atlas_agent_transcript_put:[b.p_account,b.p_thread,b.p_payload,b.p_expected_version],
     atlas_agent_quota_reserve_initialized:[b.p_account,b.p_operation,b.p_amount],
     atlas_agent_quota_settle_usage:[b.p_account,b.p_operation,b.p_model,b.p_input,b.p_output,b.p_cached],
    };
    if(!args[name]) throw Error('unexpected RPC');
    if(name==='atlas_agent_quota_settle_usage' && failSettlement) return new Response('unavailable',{status:503});
    return Response.json((await pg.query<any>(`select public.${name}(${args[name].map((_,i)=>`$${i+1}`).join(',')}) v`,args[name])).rows[0].v);
   }
   calls++; const usage={prompt_tokens:10,completion_tokens:5};
   if(b.stream) return new Response('data: '+JSON.stringify({model:'test-model',choices:[{delta:{content:'streamed'},finish_reason:'stop'}],usage})+'\n\ndata: [DONE]\n\n');
   return Response.json({model:'test-model',usage,choices:[{message:{content:'buffered'}}]});
  });vi.stubGlobal('fetch',fetcher);
  const control={blocked:0,daily_tokens:0,weekly_tokens:0};
  const d1:any={batch:async()=>[],prepare:(sql:string)=>({bind:()=>({first:async()=>sql.includes('FROM agent_controls')?control:null,run:async()=>({success:true}),all:async()=>({results:[]})}),first:async()=>null,run:async()=>({success:true}),all:async()=>({results:[]})})};
  const env:any={ENVIRONMENT:'agent-storage-test',AGENT_STORAGE_PREVIEW:'1',AGENT_QUOTA_PREVIEW:'1',AGENT_QUOTA_NAMESPACE:namespace,ADMIN_USERNAME:'admin',SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test',AGENT_HISTORY_ENCRYPTION_KEY:btoa(String.fromCharCode(...new Uint8Array(32).fill(42))),GROQ_API_KEY:'test',DB:d1};
  await putAgentDraft(env,'admin','t1',JSON.stringify({title:'test',messages:[]}),null,{title:'test',message_count:0});
  let valid=true; let session={username:'admin',role:'owner'};
  const deps:any={authFailReason:async()=>valid?'ok':'bad',sessionUserFromHeader:()=>session,clientIp:()=> 'test',writeAudit:async()=>{},agentQuotaPreviewGuardFactory:(e:any,a:string)=>createAgentQuotaRoundGuard({env:e,account:a,maximumForRequest:()=>100})};
  const app=new Hono<any>();registerAssistRoutes(app,deps);
  const req=(path:string)=>app.request(path,{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({message:'hello',thread_id:'t1',account:'attacker'})},env);
  expect((await req('/api/assist/chat')).status).toBe(200);
  expect(await (await req('/api/assist/chat/stream')).text()).toContain('event: done');
  expect(calls).toBe(2);
  expect((await pg.query<any>("select used::int,reserved::int from public.atlas_agent_quota_periods where account_id=$1 and kind='day'",[account])).rows[0]).toEqual({used:30,reserved:0});
  expect((await pg.query<any>('select count(*)::int n from public.atlas_agent_usage_events where account_id=$1',[account])).rows[0].n).toBe(2);
  await pg.query("update public.atlas_agent_quota_periods set used=39950 where account_id=$1 and kind='day'",[account]);
  const limited=await req('/api/assist/chat');expect(limited.status).toBe(429);expect(await limited.json()).toMatchObject({code:'AGENT_QUOTA'});
  const limitedStream=await (await req('/api/assist/chat/stream')).text();expect(limitedStream).toContain('AGENT_QUOTA');expect(limitedStream).not.toContain('event: done');expect(calls).toBe(2);
  valid=false;expect((await req('/api/assist/chat')).status).toBe(503);expect(calls).toBe(2);valid=true;
  // Exercise non-admin legacy charging: preview guard must not also call DO add.
  const userAccount=`deployment:${namespace}:user:7`;
  await pg.query("select public.atlas_agent_quota_initialize($1,(now() at time zone 'UTC')::date,date_trunc('week',now() at time zone 'UTC')::date,0,0)",[userAccount]);
  const legacyCalls:string[]=[];
  env.AGENT_QUOTA_HUB={idFromName:(name:string)=>name,get:()=>({fetch:async (url:string)=>{legacyCalls.push(url);return Response.json({data:{initialized:true,dailyUsed:0,weeklyUsed:0}});}})};
  env.DB={batch:async()=>[],prepare:(sql:string)=>({bind:()=>({first:async()=>sql.includes('FROM app_users')?{id:7,role:'user'}:sql.includes('FROM agent_controls')?control:null,run:async()=>({success:true}),all:async()=>({results:[]})}),first:async()=>null,run:async()=>({success:true}),all:async()=>({results:[]})})};
  await putAgentDraft(env,'alice','t1',JSON.stringify({title:'test',messages:[]}),null,{title:'test',message_count:0});
  session={username:'alice',role:'user'};
  expect((await req('/api/assist/chat')).status).toBe(200);
  expect(await (await req('/api/assist/chat/stream')).text()).toContain('event: done');
  expect(calls).toBe(4);expect(legacyCalls).toEqual(['http://atlas-quota/','http://atlas-quota/']);
  expect((await pg.query<any>("select used::int,reserved::int from public.atlas_agent_quota_periods where account_id=$1 and kind='day'",[userAccount])).rows[0]).toEqual({used:30,reserved:0});
  failSettlement=true;
  expect((await req('/api/assist/chat')).status).toBe(503);
  const failedStream=await (await req('/api/assist/chat/stream')).text();
  expect(failedStream).toContain('event: token');expect(failedStream).toContain('event: error');expect(failedStream).toContain('AGENT_QUOTA_UNAVAILABLE');expect(failedStream).not.toContain('event: done');
  expect((await pg.query<any>("select used::int,reserved::int from public.atlas_agent_quota_periods where account_id=$1 and kind='day'",[userAccount])).rows[0]).toEqual({used:30,reserved:200});
  expect(legacyCalls).toEqual(Array(4).fill('http://atlas-quota/'));expect(calls).toBe(6);
  delete deps.agentQuotaPreviewGuardFactory;expect((await req('/api/assist/chat')).status).toBe(503);expect(calls).toBe(6);
 } finally { await pg.close(); }
});
