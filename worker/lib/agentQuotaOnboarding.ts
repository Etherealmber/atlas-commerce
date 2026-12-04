/** Production onboarding for future Supabase quotas. This must only be enabled
 * together with a verified, fail-closed provider quota cutover. No existing
 * users are initialized here; only newly inserted, inactive IDs are eligible. */
import type { Env } from '../env';
import { provisionNewAgentQuota } from './agentQuotaSupabase';

export function useAgentQuotaOnboarding(env:Env):boolean {
  // Selecting production enforcement must never silently create unprovisioned
  // active users just because the separate onboarding flag was omitted.
  return env.ENVIRONMENT==='production' && env.ATLAS_DEMO!=='1' &&
    (env.AGENT_QUOTA_PROVISIONING==='supabase' || env.AGENT_QUOTA_STORAGE==='supabase');
}
export async function ensureQuotaOnboardingTable(db:D1Database):Promise<void> {
  await db.prepare(`CREATE TABLE IF NOT EXISTS agent_quota_onboarding (
    user_id INTEGER PRIMARY KEY, namespace TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`).run();
}
export async function completeAgentQuotaOnboarding(env:Env,userId:number,fetcher:typeof fetch=fetch):Promise<boolean> {
  if(!useAgentQuotaOnboarding(env)||!Number.isSafeInteger(userId)||userId<1) throw new Error('Quota onboarding unavailable');
  await ensureQuotaOnboardingTable(env.DB);
  const row=await env.DB.prepare(`SELECT u.id,u.active,u.role,p.namespace FROM app_users u JOIN agent_quota_onboarding p ON p.user_id=u.id WHERE u.id=?`).bind(userId).first() as any;
  if(!row) return false;
  if(row.active!==0 || !['user','stock','secretaire'].includes(row.role) || row.namespace!==env.AGENT_QUOTA_NAMESPACE) throw new Error('Quota onboarding unavailable');
  await provisionNewAgentQuota(env,userId,fetcher);
  // D1 batch is atomic. Only a still-pending inactive user can be activated.
  await env.DB.batch([
    env.DB.prepare(`UPDATE app_users SET active=1 WHERE id=? AND active=0 AND role IN ('user','stock','secretaire') AND EXISTS (SELECT 1 FROM agent_quota_onboarding WHERE user_id=? AND namespace=?)`).bind(userId,userId,row.namespace),
    env.DB.prepare(`DELETE FROM agent_quota_onboarding WHERE user_id=? AND namespace=? AND EXISTS (SELECT 1 FROM app_users WHERE id=? AND active=1 AND role IN ('user','stock','secretaire'))`).bind(userId,row.namespace,userId),
  ]);
  const final=await env.DB.prepare(`SELECT active,role FROM app_users WHERE id=?`).bind(userId).first() as any;
  if(!final || final.active!==1 || !['user','stock','secretaire'].includes(final.role)) throw new Error('Quota onboarding unavailable');
  return true;
}
