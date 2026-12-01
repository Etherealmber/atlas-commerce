import type { Env } from '../env';
import { decryptAgentPayload, encryptAgentPayload } from '../../experiments/agent-storage/crypto';
import { AgentStorageUnavailable, getAgentDraft, listAgentDraft, type AgentStorageFailure } from './agentSupabaseDraft';

/** No persistent writes, no actual account identifiers, no returned secrets. */
export async function probeAgentStorage(env: Env, fetcher: typeof fetch = fetch): Promise<{ key_self_test: 'pass' | 'fail'; read_rpc: 'pass' | 'fail' | 'not_checked'; read_error?: AgentStorageFailure; key_error?: 'missing' | 'invalid_format' | 'crypto_unavailable'; list_rpc?: 'pass' | 'fail'; list_error?: AgentStorageFailure }> {
  const key = String(env.AGENT_HISTORY_ENCRYPTION_KEY || '');
  if (!key) return { key_self_test: 'fail', key_error: 'missing', read_rpc: 'not_checked' };
  try {
    const decoded = atob(key);
    if (decoded.length !== 32 || btoa(decoded) !== key) throw new Error();
  } catch { return { key_self_test: 'fail', key_error: 'invalid_format', read_rpc: 'not_checked' }; }
  try {
    const cipher = await encryptAgentPayload(key, 'atlas-probe', 'probe', 'atlas-test');
    if (await decryptAgentPayload(key, 'atlas-probe', 'probe', cipher) !== 'atlas-test') throw new Error('encryption');
  } catch { return { key_self_test: 'fail', key_error: 'crypto_unavailable', read_rpc: 'not_checked' }; }
  // Both calls are bounded and read-only. Run them together so a healthy
  // status check does not pay two sequential network round trips.
  const probeAccount = `atlas-probe-${crypto.randomUUID()}`;
  const [read, list] = await Promise.allSettled([
    getAgentDraft(env, probeAccount, 'probe', fetcher),
    listAgentDraft(env, probeAccount, fetcher),
  ]);
  if (read.status === 'rejected') return { key_self_test: 'pass', read_rpc: 'fail', read_error: read.reason instanceof AgentStorageUnavailable ? read.reason.reason : 'invalid_response' };
  if (read.value !== null) return { key_self_test: 'pass', read_rpc: 'fail', read_error: 'invalid_response' };
  if (list.status === 'rejected') return { key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'fail', list_error: list.reason instanceof AgentStorageUnavailable ? list.reason.reason : 'invalid_response' };
  if (list.value.length !== 0) return { key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'fail', list_error: 'invalid_response' };
  return { key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'pass' };
}

/** Optional owner-only check of one existing active conversation; never returns its content or ID. */
export async function probeExistingAgentKey(env: Env, username: string, fetcher: typeof fetch = fetch): Promise<'verified' | 'no_sample' | 'inconclusive'> {
  try {
    if (!username) return 'inconclusive';
    const rows = await listAgentDraft(env, username, fetcher);
    if (!rows.length) return 'no_sample';
    const snapshot = await getAgentDraft(env, username, rows[0].id, fetcher);
    // A concurrent deletion/expiry is not evidence of a key mismatch.
    return snapshot ? 'verified' : 'inconclusive';
  } catch { return 'inconclusive'; }
}

/** Read-only knowledge RPC probe with a random empty scope. Does not verify
 * write grants, key continuity, live policies, or deployment readiness. */
export async function probeAgentKnowledge(env: Env, fetcher: typeof fetch = fetch): Promise<{ result:'pass'|'fail'; reason?: AgentStorageFailure }> {
  if (!/^[a-f0-9]{32}$/.test(String(env.AGENT_QUOTA_NAMESPACE||''))) return {result:'fail',reason:'configuration'};
  const key=String(env.AGENT_HISTORY_ENCRYPTION_KEY||'');
  try {
    const ciphertext=await encryptAgentPayload(key,'atlas-knowledge-probe','probe','test');
    if(await decryptAgentPayload(key,'atlas-knowledge-probe','probe',ciphertext)!=='test') throw new Error();
  } catch { return {result:'fail',reason:'configuration'}; }
  const {getKnowledgeDraft,pageKnowledgeDraft}=await import('./agentKnowledgeSupabaseDraft');
  const scope={namespace:`probe:${crypto.randomUUID().replaceAll('-','')}`,owner:'org'};
  try {
    const [item,page]=await Promise.all([getKnowledgeDraft(env,scope,'context','0'.repeat(32),fetcher),pageKnowledgeDraft(env,scope,'guardrail',null,fetcher)]);
    if(item!==null || page.length!==0) throw new AgentStorageUnavailable('invalid_response');
    return {result:'pass'};
  } catch (e) {return {result:'fail',reason:e instanceof AgentStorageUnavailable?e.reason:'invalid_response'};}
}
