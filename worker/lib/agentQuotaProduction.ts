/** Production quota selection. Never silently fall back to legacy counters.
 * No Groq chat model has a verified provider-enforced input+output cap below
 * the 40,000-token daily limit, so the certification table is intentionally
 * empty. Enabling this mode currently blocks non-admin provider calls. */
import type { Env } from '../env';
import { AgentQuotaUnavailable, provisionExistingAgentQuota, readAgentQuotaStatus } from './agentQuotaSupabase';
import { resolveAgentQuotaIdentity } from './agentQuotaIdentity';
import { createAgentQuotaRoundGuard } from './agentQuotaRoundGuard';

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
/** Until independently verified, no estimate or environment flag is accepted
 * as a certified bound. This guard fails before dispatch, including fallback,
 * retry, streaming, vision and tool rounds. */
export function productionAgentQuotaGuard(env:Env,account:string) {
  return createAgentQuotaRoundGuard({env,account,maximumForRequest:()=>{throw new AgentQuotaUnavailable('configuration');}});
}
