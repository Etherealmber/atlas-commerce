import type { Env } from '../env';
import { decryptAgentPayload, encryptAgentPayload } from '../../experiments/agent-storage/crypto';
import { AgentStorageUnavailable, getAgentDraft, listAgentDraft, type AgentStorageFailure } from './agentSupabaseDraft';

/** No persistent writes, no actual account identifiers, no returned secrets. */
export async function probeAgentStorage(env: Env, fetcher: typeof fetch = fetch): Promise<{ key_self_test: 'pass' | 'fail'; read_rpc: 'pass' | 'fail' | 'not_checked'; read_error?: AgentStorageFailure; list_rpc?: 'pass' | 'fail'; list_error?: AgentStorageFailure }> {
  const key = String(env.AGENT_HISTORY_ENCRYPTION_KEY || '');
  try {
    const cipher = await encryptAgentPayload(key, 'atlas-probe', 'probe', 'atlas-test');
    if (await decryptAgentPayload(key, 'atlas-probe', 'probe', cipher) !== 'atlas-test') throw new Error('encryption');
  } catch { return { key_self_test: 'fail', read_rpc: 'not_checked' }; }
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
