/** Production quota selection. Never silently fall back to legacy counters.
 * Default remains fail-closed. Explicit beta estimation admits approximate
 * reservations after the beta SQL is installed and can overshoot the limit. */
import type { Env } from '../env';
import { AgentQuotaUnavailable, provisionExistingAgentQuota, readAgentQuotaStatus } from './agentQuotaSupabase';
import { resolveAgentQuotaIdentity } from './agentQuotaIdentity';
import { createAgentQuotaRoundGuard } from './agentQuotaRoundGuard';
import { estimateAgentRound } from './agentQuotaEstimate';

export function useProductionAgentQuota(env:Env):boolean {
  return env.ENVIRONMENT==='production' && env.ATLAS_DEMO!=='1' && env.AGENT_QUOTA_STORAGE==='supabase';
}
export async function productionAgentQuotaStatus(env:Env,session:{username:string;role:string}) {
  const identity=await resolveAgentQuotaIdentity(env,session);
  // Explicit cutover-only option. The setting is not a writer fence; enabling
  // it safely requires old deployments to have been fenced and drained first.
  if(env.AGENT_QUOTA_EXISTING_USERS==='conservative' && identity.userId !== null) {
    await provisionExistingAgentQuota(env,identity.userId);
  }
  const status=await readAgentQuotaStatus(env,identity.account);
  const dailyCommitted=status.dailyUsed+status.dailyReserved,weeklyCommitted=status.weeklyUsed+status.weeklyReserved;
  if(!Number.isSafeInteger(dailyCommitted)||!Number.isSafeInteger(weeklyCommitted)) throw new AgentQuotaUnavailable('invalid_response');
  return {...status,account:identity.account,userId:identity.userId,dailyCommitted,weeklyCommitted};
}
/** Approximate mode is explicitly opted in and is not a certified bound.
 * Without that opt-in, fail before every provider round. */
export function productionAgentQuotaGuard(env:Env,account:string,additionalTextModels:readonly string[] = []) {
  if (env.AGENT_QUOTA_ESTIMATION === 'beta') return createAgentQuotaRoundGuard({env,account,maximumForRequest:request => estimateAgentRound(request, additionalTextModels),allowOverrun:true});
  return createAgentQuotaRoundGuard({env,account,maximumForRequest:()=>{throw new AgentQuotaUnavailable('configuration');}});
}
