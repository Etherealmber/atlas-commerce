import type { Env } from '../env';
import { listAgentDraft, tombstoneAgentDraft } from './agentSupabaseDraft';

/**
 * Bounded, retryable conversation wipe using the existing account-scoped RPCs.
 * Each tombstone clears the snapshot and transcript and queues R2 image cleanup.
 * No legacy R2 prefixes, other accounts, knowledge, quotas or pending client
 * operations are touched. This does not fence creation of new conversations.
 */
export async function deleteActiveAgentConversations(env: Env, username: string, fetcher: typeof fetch = fetch): Promise<{ removed: number; complete: boolean }> {
  let removed = 0;
  for (let page = 0; page < 5; page++) {
    const rows = await listAgentDraft(env, username, fetcher);
    if (!rows.length) return { removed, complete: true };
    // Await every operation, including failures, before reporting an incomplete
    // pass. Repeating the request is safe: tombstoned rows disappear from list.
    const settled = await Promise.allSettled(rows.map(row => tombstoneAgentDraft(env, username, row.id, fetcher)));
    removed += settled.filter(result => result.status === 'fulfilled').length;
    if (settled.some(result => result.status === 'rejected')) return { removed, complete: false };
  }
  const remaining = await listAgentDraft(env, username, fetcher);
  return { removed, complete: remaining.length === 0 };
}
