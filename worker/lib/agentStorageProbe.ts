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
  try {
    // Random probe account is deliberately unrelated to any real user. Reading
    // a missing row never creates state, even when the production mode is off.
    const probeAccount = `atlas-probe-${crypto.randomUUID()}`;
    const row = await getAgentDraft(env, probeAccount, 'probe', fetcher);
    if (row !== null) throw new Error('unexpected row');
    try {
      const rows = await listAgentDraft(env, probeAccount, fetcher);
      if (rows.length !== 0) throw new Error('unexpected rows');
      return { key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'pass' };
    } catch (error) { return { key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'fail', list_error: error instanceof AgentStorageUnavailable ? error.reason : 'invalid_response' }; }
  } catch (error) { return { key_self_test: 'pass', read_rpc: 'fail', read_error: error instanceof AgentStorageUnavailable ? error.reason : 'invalid_response' }; }
}
