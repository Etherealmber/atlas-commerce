import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { groqChat, groqChatWithTools, groqChatStreamWithTools } from '../lib/assist';
import { createAgentQuotaRoundGuard } from '../lib/agentQuotaRoundGuard';
import type { Env } from '../env';

it('reserves each provider/tool round and holds missing usage or uncertain outcomes', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role');
    for (const file of ['agent-usage-draft.sql','agent-quota-reservations-draft.sql','agent-quota-usage-atomic-draft.sql','agent-quota-cutover-draft.sql']) await db.exec(readFileSync(`supabase/${file}`,'utf8'));
    const env = {SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test'} as Env;
    const rpc: typeof fetch = async (url,init) => {
      const name=String(url).split('/').pop(), b=JSON.parse(String(init?.body));
      const args=name==='atlas_agent_quota_reserve_initialized' ? [b.p_account,b.p_operation,b.p_amount] : [b.p_account,b.p_operation,b.p_model,b.p_input,b.p_output,b.p_cached];
      const rows=await db.query<any>(`select public.${name}(${args.map((_,i)=>`$${i+1}`).join(',')}) v`,args); return Response.json(rows.rows[0].v);
    };
    await db.query("select public.atlas_agent_quota_initialize('user:9',(now() at time zone 'UTC')::date,date_trunc('week',now() at time zone 'UTC')::date,0,0)");
    const guard=createAgentQuotaRoundGuard({env,account:'user:9',maximumForRequest:()=>100,fetcher:rpc});
    let calls=0;
    const fetcher: typeof fetch = async () => {
      calls++;
      const message=calls===1 ? {tool_calls:[{id:'call_1',function:{name:'lookup',arguments:'{}'}}]} : {content:'done'};
      return Response.json({model:'test-model',usage:{prompt_tokens:20,completion_tokens:5},choices:[{message}]});
    };
    const result=await groqChatWithTools({apiKey:'key',model:'test-model',system:'s',message:'m',tools:[],executor:async()=>({ok:true}),fetchImpl:fetcher,roundGuard:guard});
    expect(result.reply).toBe('done'); expect(calls).toBe(2);
    let counts=(await db.query<any>("select used::int,reserved::int from public.atlas_agent_quota_periods where account_id='user:9' and kind='day'")).rows[0];
    expect(counts).toEqual({used:50,reserved:0});
    expect((await db.query<any>("select count(*)::int n from public.atlas_agent_usage_events where account_id='user:9'")).rows[0].n).toBe(2);
    const missing: typeof fetch=async()=>Response.json({model:'test-model',choices:[{message:{content:'unreported'}}]});
    await expect(groqChat({apiKey:'key',model:'test-model',system:'s',message:'m',fetchImpl:missing,roundGuard:guard})).rejects.toThrow('usage unavailable');
    const noRetry: typeof fetch=async()=>{calls++;return new Response('down',{status:503});};
    await expect(groqChat({apiKey:'key',model:'test-model',system:'s',message:'m',fetchImpl:noRetry,roundGuard:guard})).rejects.toThrow('outcome unknown');
    expect(calls).toBe(3);
    const stream: typeof fetch=async()=>new Response('data: '+JSON.stringify({model:'test-model',choices:[{delta:{content:'hi'},finish_reason:'stop'}],usage:{prompt_tokens:8,completion_tokens:3}})+'\n\ndata: [DONE]\n\n');
    const parts:string[]=[];
    const out=await groqChatStreamWithTools({apiKey:'key',model:'test-model',system:'s',message:'m',tools:[],executor:async()=>({ok:true}),onToken:t=>parts.push(t),fetchImpl:stream,roundGuard:guard});
    expect(out.reply).toBe('hi'); expect(parts).toEqual(['hi']);
    counts=(await db.query<any>("select used::int,reserved::int from public.atlas_agent_quota_periods where account_id='user:9' and kind='day'")).rows[0];
    expect(counts).toEqual({used:61,reserved:200});
    let streamCalls = 0;
    const multiple: typeof fetch = async () => {
      streamCalls++;
      const delta = streamCalls === 1 ? {tool_calls:[{index:0,id:'c1',function:{name:'lookup',arguments:'{}'}}]} : {content:'second'};
      return new Response('data: '+JSON.stringify({model:'test-model',choices:[{delta,finish_reason:streamCalls===1?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:2}})+'\n\ndata: [DONE]\n\n');
    };
    await groqChatStreamWithTools({apiKey:'key',model:'test-model',system:'s',message:'m',tools:[],executor:async()=>({ok:true}),onToken:()=>{},fetchImpl:multiple,roundGuard:guard});
    expect(streamCalls).toBe(2);
    counts=(await db.query<any>("select used::int,reserved::int from public.atlas_agent_quota_periods where account_id='user:9' and kind='day'")).rows[0];
    expect(counts).toEqual({used:85,reserved:200});
    const absentStream: typeof fetch=async()=>new Response('data: '+JSON.stringify({choices:[{delta:{content:'incomplete usage'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
    await expect(groqChatStreamWithTools({apiKey:'key',model:'test-model',system:'s',message:'m',tools:[],executor:async()=>({ok:true}),onToken:()=>{},fetchImpl:absentStream,roundGuard:guard})).rejects.toThrow('usage unavailable');
    counts=(await db.query<any>("select used::int,reserved::int from public.atlas_agent_quota_periods where account_id='user:9' and kind='day'")).rows[0];
    expect(counts).toEqual({used:85,reserved:300});
  } finally { await db.close(); }
});
