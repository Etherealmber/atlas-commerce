import { expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { estimateAgentRound } from '../lib/agentQuotaEstimate';
import { withAgentQuotaReservation } from '../lib/agentQuotaSupabase';

it('estimates whole request including tools and images without charging base64 bytes as text', () => {
 const req=(url:string,tools:any[]=[])=>({model:'qwen/qwen3.8-27b',body:JSON.stringify({model:'qwen/qwen3.8-27b',max_tokens:700,messages:[{role:'user',content:[{type:'image_url',image_url:{url}}]}],tools})});
 const small=estimateAgentRound(req('data:image/png;base64,AAAA'));
 expect(estimateAgentRound(req('data:image/png;base64,'+'A'.repeat(10000)))).toBe(small);
 expect(estimateAgentRound(req('data:image/png;base64,AAAA',[{name:'tool',description:'a'.repeat(1000)}]))).toBeGreaterThan(small);
 expect(()=>estimateAgentRound({model:'other',body:'{}'})).toThrow();
});

it('records the full provider overrun, blocks later calls, and preserves replay and privileges', async()=>{
 const db=new PGlite();
 try {
  await db.exec('create role anon; create role authenticated; create role service_role');
  await db.exec(readFileSync('supabase/agent-quota-install-candidate.sql','utf8'));
  await db.exec(readFileSync('supabase/agent-quota-beta-overrun.sql','utf8'));
  const account=`deployment:${'a'.repeat(32)}:user:1`, op='b'.repeat(32);
  const q=async(sql:string,args:unknown[])=>(await db.query<any>(sql,args)).rows[0].v;
  await q('select public.atlas_agent_quota_ensure_new($1) v',[account]);
  await q('select public.atlas_agent_quota_reserve_initialized($1,$2,$3) v',[account,op,100]);
  expect(await q('select public.atlas_agent_quota_settle_usage($1,$2,$3,$4,$5,$6) v',[account,op,'qwen',40000,100,null])).toMatchObject({ok:true});
  expect(await q('select public.atlas_agent_quota_status($1) v',[account])).toMatchObject({daily_used:40100,weekly_used:40100,daily_reserved:0});
  expect(await q('select public.atlas_agent_quota_reserve_initialized($1,$2,$3) v',[account,'c'.repeat(32),1])).toMatchObject({ok:false,quota_exceeded:true});
  expect(await q('select public.atlas_agent_quota_settle_usage($1,$2,$3,$4,$5,$6) v',[account,op,'qwen',40000,100,null])).toMatchObject({ok:true,replayed:true});
  expect((await db.query<any>("select has_function_privilege('service_role','public.atlas_agent_quota_settle(text,text,integer)','execute') v")).rows[0].v).toBe(false);
 } finally { await db.close(); }
});

it('beta bridge forwards true provider usage greater than reservation',async()=>{
 const fetcher=vi.fn(async(url:any,options:any)=>String(url).includes('reserve_initialized') ? Response.json({ok:true,replayed:false,status:'reserved'}) : (expect(JSON.parse(options.body)).toMatchObject({p_input:120,p_output:20}),Response.json({ok:true,replayed:false}))) as unknown as typeof fetch;
 const out=await withAgentQuotaReservation({env:{SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test'} as any,account:'user:1',operation:'a'.repeat(32),maximum:100,allowOverrun:true,fetcher,dispatch:async()=>({value:'ok',usage:{model:'qwen',input:120,output:20,cached:null}})});
 expect(out).toBe('ok');
});

it('integrates the beta production guard with a real fake ledger for tool rounds and concurrent admissions', async()=>{
 const {productionAgentQuotaGuard}=await import('../lib/agentQuotaProduction');
 const {groqChatWithTools}=await import('../lib/assist');
 const db=new PGlite();
 try {
  await db.exec('create role anon;create role authenticated;create role service_role');
  await db.exec(readFileSync('supabase/agent-quota-install-candidate.sql','utf8'));
  await db.exec(readFileSync('supabase/agent-quota-beta-overrun.sql','utf8'));
  const account=`deployment:${'d'.repeat(32)}:user:23`;
  await db.query('select public.atlas_agent_quota_ensure_new($1)',[account]);
  const fnArgs:Record<string,string[]>={atlas_agent_quota_reserve_initialized:['p_account','p_operation','p_amount'],atlas_agent_quota_settle_usage:['p_account','p_operation','p_model','p_input','p_output','p_cached']};
  vi.stubGlobal('fetch',async(url:any,init:any)=>{
   const name=String(url).split('/').pop()!,fields=fnArgs[name];if(!fields) throw Error('unexpected endpoint');
   const body=JSON.parse(init.body),args=fields.map(k=>body[k]);
   return Response.json((await db.query<any>(`select public.${name}(${args.map((_,i)=>`$${i+1}`).join(',')}) v`,args)).rows[0].v);
  });
  const guard=productionAgentQuotaGuard({AGENT_QUOTA_ESTIMATION:'beta',SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test'} as any,account);
  let calls=0;
  const provider:typeof fetch=async()=>{calls++;return Response.json({model:'qwen/qwen3.8-27b',usage:{prompt_tokens:400,completion_tokens:20},choices:[{message:calls===1?{tool_calls:[{id:'call1',function:{name:'lookup',arguments:'{}'}}]}:{content:'done'}}]});};
  const reply=await groqChatWithTools({apiKey:'test',system:'system',message:'test',tools:[],executor:async()=>({ok:true}),fetchImpl:provider,roundGuard:guard});
  expect(reply.reply).toBe('done');expect(calls).toBe(2);
  const status=async()=>(await db.query<any>('select public.atlas_agent_quota_status($1) v',[account])).rows[0].v;
  expect(await status()).toMatchObject({daily_used:840,weekly_used:840,daily_reserved:0});
  await db.query("update public.atlas_agent_quota_periods set used=39000 where account_id=$1 and kind='day'",[account]);
  const operations=await Promise.all(Array.from({length:10},(_,i)=>db.query<any>('select public.atlas_agent_quota_reserve_initialized($1,$2,$3) v',[account,(i+1).toString(16).padStart(32,'0'),250])));
  expect(operations.filter(r=>r.rows[0].v.ok)).toHaveLength(4);
  expect(await status()).toMatchObject({daily_used:39000,daily_reserved:1000});
 } finally {vi.unstubAllGlobals();await db.close();}
});
