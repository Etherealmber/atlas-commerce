import type { Env } from '../env';
import { getOwnerUsername } from './authHelpers';
import { AgentQuotaUnavailable, quotaAccountForVerifiedIdentity } from './agentQuotaSupabase';

/** Invoke only after the normal session authentication has succeeded. */
export async function resolveAgentQuotaIdentity(env: Env, session: { username?: unknown; role?: unknown }): Promise<{ account: string; userId: number | null }> {
  const username = typeof session?.username === 'string' ? session.username.trim().toLowerCase() : '';
  const role = typeof session?.role === 'string' ? session.role : '';
  const namespace = String(env.AGENT_QUOTA_NAMESPACE || '');
  if (!username || !/^[a-f0-9]{32}$/.test(namespace)) throw new AgentQuotaUnavailable('configuration');
  if (username === getOwnerUsername(env)) {
    if (role !== 'owner') throw new AgentQuotaUnavailable('configuration');
    return { account: quotaAccountForVerifiedIdentity(namespace, { kind: 'owner' }), userId: null };
  }
  if (role === 'owner' || !['admin', 'secretaire', 'stock', 'user'].includes(role)) throw new AgentQuotaUnavailable('configuration');
  let row: any;
  try { row = await env.DB.prepare('SELECT id, role FROM app_users WHERE username = ? AND active = 1').bind(username).first(); }
  catch { throw new AgentQuotaUnavailable('upstream'); }
  if (!row || row.role !== role || !Number.isSafeInteger(row.id) || row.id < 1) throw new AgentQuotaUnavailable('configuration');
  return { account: quotaAccountForVerifiedIdentity(namespace, { kind: 'user', id: row.id }), userId: row.id };
}
