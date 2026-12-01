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
async function rpc(env: Env, name: 'atlas_agent_quota_ensure_new' | 'atlas_agent_quota_ensure_existing' | 'atlas_agent_quota_reserve_initialized' | 'atlas_agent_quota_settle_usage' | 'atlas_agent_quota_status' | 'atlas_agent_usage_summary' | 'atlas_agent_usage_admin_summary', body: object, fetcher: Fetcher): Promise<any> {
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

/** Provision only an account proven newly created and inactive by the caller.
 * The RPC is replay-safe and never resets existing counters. */
export async function provisionNewAgentQuota(env:Env, userId:number, fetcher:Fetcher=fetch):Promise<void> {
  const namespace=String(env.AGENT_QUOTA_NAMESPACE||'');
  const account=quotaAccountForVerifiedIdentity(namespace,{kind:'user',id:userId});
  const result=await rpc(env,'atlas_agent_quota_ensure_new',{p_account:account},fetcher);
  if(result?.ok!==true || typeof result.created!=='boolean') throw new AgentQuotaUnavailable('invalid_response');
}

/** Only for a verified active account after a fenced, drained cutover. Never
 * resets an initialized account; unknown prior usage starts at both limits. */
export async function provisionExistingAgentQuota(env:Env, userId:number, fetcher:Fetcher=fetch):Promise<void> {
  const account=quotaAccountForVerifiedIdentity(String(env.AGENT_QUOTA_NAMESPACE||''),{kind:'user',id:userId});
  const result=await rpc(env,'atlas_agent_quota_ensure_existing',{p_account:account},fetcher);
  if(result?.ok!==true || typeof result.created!=='boolean') throw new AgentQuotaUnavailable('invalid_response');
}

export type ProviderUsage = { model: string; input: number; output: number; cached: number | null };
function validUsage(u: ProviderUsage, limit: number): boolean {
  return !!u && typeof u.model === 'string' && u.model.length > 0 && u.model.length <= 120 &&
    Number.isSafeInteger(u.input) && u.input >= 0 && u.input <= 10_000_000 && Number.isSafeInteger(u.output) && u.output >= 0 && u.output <= 10_000_000 &&
    u.input + u.output <= limit && (u.cached === null || (Number.isSafeInteger(u.cached) && u.cached >= 0 && u.cached <= u.input));
}

/**
 * One provider dispatch per reservation, separately for every round. Strict
 * mode requires a provider-enforced bound; beta mode permits actual overruns
 * only with the matching SQL upgrade and therefore is not a hard quota.
 * No retry follows ambiguous RPC/provider failures. A replay is never dispatched.
 * This primitive alone does not establish bounds, migration, or cutover safety.
 */
export async function withAgentQuotaReservation<T>(opts: {
  env: Env; account: string; operation: string; maximum: number;
  dispatch: () => Promise<{ value: T; usage: ProviderUsage }>;
  fetcher?: Fetcher; allowOverrun?: boolean;
}): Promise<T> {
  if (!/^(?:deployment:[a-f0-9]{32}:)?(?:user:[1-9][0-9]*|owner)$/.test(opts.account) || !/^[a-f0-9]{32}$/.test(opts.operation) || !Number.isSafeInteger(opts.maximum) || opts.maximum < 1 || opts.maximum > 40000) throw new AgentQuotaUnavailable('configuration');
  const fetcher = opts.fetcher || fetch;
  const reservation = await rpc(opts.env, 'atlas_agent_quota_reserve_initialized', { p_account: opts.account, p_operation: opts.operation, p_amount: opts.maximum }, fetcher);
  if (reservation?.ok === false && reservation.quota_exceeded === true) throw new AgentQuotaExceeded();
  if (reservation?.ok !== true || typeof reservation.replayed !== 'boolean' || reservation.status !== 'reserved') throw new AgentQuotaUnavailable('invalid_response');
  if (reservation.replayed) throw new AgentQuotaUnavailable('replayed');
  // If dispatch throws or reports unknown/invalid usage, deliberately retain the
  // entire reservation. The request may already have been billed.
  const result = await opts.dispatch();
  if (!result || !validUsage(result.usage, opts.allowOverrun ? 20_000_000 : opts.maximum)) throw new AgentQuotaUnavailable('settlement');
  const { model, input, output, cached } = result.usage;
  const settled = await rpc(opts.env, 'atlas_agent_quota_settle_usage', { p_account: opts.account, p_operation: opts.operation, p_model: model, p_input: input, p_output: output, p_cached: cached }, fetcher);
  if (settled?.ok !== true || typeof settled.replayed !== 'boolean') throw new AgentQuotaUnavailable('settlement');
  return result.value;
}

/** Read-only draft, not connected to policy routes. Holds are distinct from known usage. */
export async function readAgentQuotaStatus(env: Env, account: string, fetcher: typeof fetch = fetch): Promise<{ dailyUsed: number; dailyReserved: number; weeklyUsed: number; weeklyReserved: number; dailyResetsAt: string; weeklyResetsAt: string }> {
  if (!/^(?:deployment:[a-f0-9]{32}:)?(?:user:[1-9][0-9]*|owner)$/.test(account)) throw new AgentQuotaUnavailable('configuration');
  const value = await rpc(env, 'atlas_agent_quota_status', { p_account: account }, fetcher);
  const nums = [value?.daily_used, value?.daily_reserved, value?.weekly_used, value?.weekly_reserved];
  if (value?.ok !== true || value.daily_limit !== 40000 || value.weekly_limit !== 200000 || nums.some(n => !Number.isSafeInteger(n) || n < 0) ||
    typeof value.daily_resets_at !== 'string' || !Number.isFinite(Date.parse(value.daily_resets_at)) ||
    typeof value.weekly_resets_at !== 'string' || !Number.isFinite(Date.parse(value.weekly_resets_at))) throw new AgentQuotaUnavailable('invalid_response');
  return { dailyUsed: nums[0], dailyReserved: nums[1], weeklyUsed: nums[2], weeklyReserved: nums[3], dailyResetsAt: value.daily_resets_at, weeklyResetsAt: value.weekly_resets_at };
}

/** Derive only after authenticating the session and verifying the owner or active D1 row. */
export function quotaAccountForVerifiedIdentity(namespace: string, identity: { kind: 'owner' } | { kind: 'user'; id: number }): string {
  if (!/^[a-f0-9]{32}$/.test(namespace) || !identity || (identity.kind !== 'owner' && identity.kind !== 'user')) throw new AgentQuotaUnavailable('configuration');
  const suffix = identity.kind === 'owner' ? 'owner' : quotaAccountForUserId(identity.id);
  return `deployment:${namespace}:${suffix}`;
}

export type AgentUsageSummaryRow = { day: string; model: string; calls: number; inputTokens: number; outputTokens: number; cachedTokens: number | null; cachedUnknownCalls: number };
/** Draft personal usage read. Unknown cached usage remains null rather than zero. */
export async function readAgentUsageSummary(env: Env, account: string, fetcher: typeof fetch = fetch): Promise<AgentUsageSummaryRow[]> {
  if (!/^(?:deployment:[a-f0-9]{32}:)?(?:user:[1-9][0-9]*|owner)$/.test(account)) throw new AgentQuotaUnavailable('configuration');
  const rows = await rpc(env, 'atlas_agent_usage_summary', { p_account: account }, fetcher);
  if (!Array.isArray(rows) || rows.length > 120) throw new AgentQuotaUnavailable('invalid_response');
  return validateUsageRows(rows);
}


function validateUsageRows(rows: any[]): AgentUsageSummaryRow[] {
  return rows.map(row => {
    const n = [row?.calls, row?.input_tokens, row?.output_tokens, row?.cached_unknown_calls];
    if (!row || typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) || !Number.isFinite(Date.parse(row.day)) ||
      typeof row.model !== 'string' || !row.model || row.model.length > 120 || n.some(x => !Number.isSafeInteger(x) || x < 0) ||
      row.calls < 1 || row.cached_unknown_calls > row.calls ||
      (row.cached_tokens !== null && (!Number.isSafeInteger(row.cached_tokens) || row.cached_tokens < 0 || row.cached_tokens > row.input_tokens))) throw new AgentQuotaUnavailable('invalid_response');
    return {day:row.day, model:row.model, calls:row.calls, inputTokens:row.input_tokens, outputTokens:row.output_tokens, cachedTokens:row.cached_tokens, cachedUnknownCalls:row.cached_unknown_calls};
  });
}

/** Preview administrator report; caller must authenticate and authorize first. */
export async function readAgentAdminUsageSummary(env: Env, namespace: string, fetcher: typeof fetch = fetch): Promise<Array<AgentUsageSummaryRow & { account: string }>> {
  if (!/^[a-f0-9]{32}$/.test(namespace)) throw new AgentQuotaUnavailable('configuration');
  const rows = await rpc(env, 'atlas_agent_usage_admin_summary', { p_namespace: namespace }, fetcher);
  if (!Array.isArray(rows) || rows.length > 120 || rows.some(row => typeof row?.account !== 'string' || !/^(?:owner|user:[1-9][0-9]*)$/.test(row.account) || row.account.length > 32)) throw new AgentQuotaUnavailable('invalid_response');
  const parsed = validateUsageRows(rows);
  return parsed.map((row, index) => ({ ...row, account: rows[index].account }));
}
