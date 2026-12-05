import { expect, it } from 'vitest';
import { AgentQuotaUnavailable, quotaAccountForVerifiedIdentity, readAgentQuotaStatus } from '../lib/agentQuotaSupabase';
import type { Env } from '../env';

it('derives deployment-scoped identities and validates fail-closed status results', async () => {
 const ns='a'.repeat(32), other='b'.repeat(32);
 expect(quotaAccountForVerifiedIdentity(ns,{kind:'owner'})).toBe(`deployment:${ns}:owner`);
 expect(quotaAccountForVerifiedIdentity(ns,{kind:'user',id:7})).toBe(`deployment:${ns}:user:7`);
 expect(quotaAccountForVerifiedIdentity(ns,{kind:'user',id:7})).not.toBe(quotaAccountForVerifiedIdentity(other,{kind:'user',id:7}));
 expect(()=>quotaAccountForVerifiedIdentity('invalid',{kind:'owner'})).toThrow();
 expect(()=>quotaAccountForVerifiedIdentity(ns,{kind:'user',id:0})).toThrow();
 const env={SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test'} as Env;
 const account=quotaAccountForVerifiedIdentity(ns,{kind:'user',id:7});
 let request:any;
 const good:typeof fetch=async (_url,init)=>{request=JSON.parse(String(init?.body));return Response.json({ok:true,daily_used:12,daily_reserved:8,weekly_used:51,weekly_reserved:8,daily_limit:40000,weekly_limit:200000,daily_resets_at:'2026-11-30T00:00:00Z',weekly_resets_at:'2026-12-07T00:00:00Z'});};
 expect(await readAgentQuotaStatus(env,account,good)).toMatchObject({dailyUsed:12,dailyReserved:8,weeklyUsed:51,weeklyReserved:8});
 expect(request.p_account).toBe(account);
 const broken:typeof fetch=async()=>Response.json({ok:true,daily_used:0,daily_reserved:-1,weekly_used:0,weekly_reserved:0,daily_limit:40000,weekly_limit:200000});
 await expect(readAgentQuotaStatus(env,account,broken)).rejects.toBeInstanceOf(AgentQuotaUnavailable);
 await expect(readAgentQuotaStatus(env,account,async()=>Response.json({ok:false,not_initialized:true}))).rejects.toBeInstanceOf(AgentQuotaUnavailable);
 await expect(readAgentQuotaStatus(env,account,async()=>{throw Error('offline');})).rejects.toBeInstanceOf(AgentQuotaUnavailable);
});
