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
