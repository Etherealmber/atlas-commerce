/** Server-only quota primitives. Not enabled on Agent routes until cutover is safe. */
import type { Env } from '../env';
import { supabaseJournalConfig } from './journalSupabase';

export class AgentQuotaUnavailable extends Error {
  constructor(readonly reason: 'configuration' | 'network' | 'upstream' | 'invalid_response' | 'replayed' | 'settlement') {
    super('Agent quota unavailable');
  }
}
export class AgentQuotaExceeded extends Error {
  constructor() { super('Agent quota exceeded'); }
}

/** Call only after authentication; account IDs are chosen by the server, never the request body. */
export function quotaAccountForUserId(id: unknown): string {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new AgentQuotaUnavailable('configuration');
  return `user:${id}`;
}

type Fetcher = typeof fetch;
async function rpc(env: Env, name: 'atlas_agent_quota_reserve_initialized' | 'atlas_agent_quota_settle_usage', body: object, fetcher: Fetcher): Promise<any> {
  let config: ReturnType<typeof supabaseJournalConfig>;
  try { config = supabaseJournalConfig(env); } catch { throw new AgentQuotaUnavailable('configuration'); }
  const headers: Record<string, string> = { apikey: config.key, 'content-type': 'application/json' };
  if (!config.key.startsWith('sb_secret_')) headers.Authorization = `Bearer ${config.key}`;
  let res: Response;
  try {
    res = await fetcher(`${config.base}/rest/v1/rpc/${name}`, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(8000) });
  } catch { throw new AgentQuotaUnavailable('network'); }
  if (!res.ok) throw new AgentQuotaUnavailable('upstream');
  try { return await res.json(); } catch { throw new AgentQuotaUnavailable('invalid_response'); }
}

export type ProviderUsage = { model: string; input: number; output: number; cached: number | null };
function validUsage(u: ProviderUsage, limit: number): boolean {
  return !!u && typeof u.model === 'string' && u.model.length > 0 && u.model.length <= 120 &&
    Number.isSafeInteger(u.input) && u.input >= 0 && Number.isSafeInteger(u.output) && u.output >= 0 &&
    u.input + u.output <= limit && (u.cached === null || (Number.isSafeInteger(u.cached) && u.cached >= 0 && u.cached <= u.input));
}

/**
 * One provider dispatch per reservation. The caller MUST supply a provider-enforced
 * maximum covering input and output, and call this separately for every round.
 * No retry follows ambiguous RPC/provider failures. A replay is never dispatched.
 * This primitive alone does not establish bounds, migration, or cutover safety.
 */
export async function withAgentQuotaReservation<T>(opts: {
  env: Env; account: string; operation: string; maximum: number;
  dispatch: () => Promise<{ value: T; usage: ProviderUsage }>;
  fetcher?: Fetcher;
}): Promise<T> {
  if (!/^user:[1-9][0-9]*$/.test(opts.account) || !/^[a-f0-9]{32}$/.test(opts.operation) || !Number.isSafeInteger(opts.maximum) || opts.maximum < 1 || opts.maximum > 40000) throw new AgentQuotaUnavailable('configuration');
  const fetcher = opts.fetcher || fetch;
  const reservation = await rpc(opts.env, 'atlas_agent_quota_reserve_initialized', { p_account: opts.account, p_operation: opts.operation, p_amount: opts.maximum }, fetcher);
  if (reservation?.ok === false && reservation.quota_exceeded === true) throw new AgentQuotaExceeded();
  if (reservation?.ok !== true || typeof reservation.replayed !== 'boolean' || reservation.status !== 'reserved') throw new AgentQuotaUnavailable('invalid_response');
  if (reservation.replayed) throw new AgentQuotaUnavailable('replayed');
  // If dispatch throws or reports unknown/invalid usage, deliberately retain the
  // entire reservation. The request may already have been billed.
  const result = await opts.dispatch();
  if (!result || !validUsage(result.usage, opts.maximum)) throw new AgentQuotaUnavailable('settlement');
  const { model, input, output, cached } = result.usage;
  const settled = await rpc(opts.env, 'atlas_agent_quota_settle_usage', { p_account: opts.account, p_operation: opts.operation, p_model: model, p_input: input, p_output: output, p_cached: cached }, fetcher);
  if (settled?.ok !== true || typeof settled.replayed !== 'boolean') throw new AgentQuotaUnavailable('settlement');
  return result.value;
}
