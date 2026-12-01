import { expect, it } from 'vitest';
import { AgentQuotaUnavailable, readAgentUsageSummary } from '../lib/agentQuotaSupabase';
import type { Env } from '../env';
it('validates per-model usage and preserves unknown cached tokens', async () => {
 const env={SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test'} as Env;
 const account='deployment:'+ 'a'.repeat(32)+':user:7'; let body:any;
 const base={day:'2026-11-29',model:'model',calls:2,input_tokens:32,output_tokens:5,cached_tokens:null,cached_unknown_calls:2};
 const fetcher:typeof fetch=async(_url,init)=>{body=JSON.parse(String(init?.body));return Response.json([base]);};
 expect(await readAgentUsageSummary(env,account,fetcher)).toEqual([{day:'2026-11-29',model:'model',calls:2,inputTokens:32,outputTokens:5,cachedTokens:null,cachedUnknownCalls:2}]);
 expect(body.p_account).toBe(account);
 for (const patch of [{cached_tokens:33},{cached_unknown_calls:3},{calls:0},{input_tokens:-1},{model:''}]) {
  await expect(readAgentUsageSummary(env,account,async()=>Response.json([{...base,...patch}]))).rejects.toBeInstanceOf(AgentQuotaUnavailable);
 }
 await expect(readAgentUsageSummary(env,account,async()=>new Response('bad',{status:403}))).rejects.toBeInstanceOf(AgentQuotaUnavailable);
});
