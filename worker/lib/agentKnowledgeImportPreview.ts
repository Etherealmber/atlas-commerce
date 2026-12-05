/**
 * Isolated test-only orchestration. NOT a production migration runner.
 * Input must be an authoritative, already fenced snapshot and identity map.
 * Import is not atomic: failed runs can leave encrypted records in test
 * Supabase, so reruns reconcile exact matches and never overwrite/tombstones.
 * Unknown scopes cannot be discovered here; success does not prove cutover.
 * Never log or persist the plaintext snapshot/plan.
 */
import type { Env } from '../env';
import { useAgentStoragePreview } from './agentSupabaseDraft';
import { planKnowledgeMigrationDraft, type KnowledgeSnapshotDraft } from './agentKnowledgeMigrationDraft';
import { importKnowledgeDraft, type KnowledgeKind } from './agentKnowledgeSupabaseDraft';
import { verifyKnowledgeMigrationDraft } from './agentKnowledgeVerifyDraft';

const kinds: KnowledgeKind[] = ['memory','context','guardrail','tool_pref','doc'];
function fail(): never { throw new Error('Knowledge preview import unavailable'); }
export async function importKnowledgePreview(env: Env, namespace: string, snapshot: KnowledgeSnapshotDraft, identities: Record<string,string>, fetcher: typeof fetch = fetch): Promise<{ items:number; domains:number }> {
  if (!useAgentStoragePreview(env) || (env as any).AGENT_KNOWLEDGE_PREVIEW !== '1' || typeof namespace !== 'string' || !/^[a-f0-9]{32}$/.test(namespace) || !identities || typeof identities !== 'object' || Array.isArray(identities)) fail();
  const mappings=Object.entries(identities);
  if (mappings.length > 50) fail();
  const owners=new Set<string>();
  for (const [username,account] of mappings) {
    if (!username || typeof account !== 'string' || !/^(?:owner|user:[1-9][0-9]*)$/.test(account) || owners.has(account)) fail();
    owners.add(account);
  }
  const plan=await planKnowledgeMigrationDraft(namespace,snapshot,identities);
  const domains=[...owners,'org'].flatMap(owner=>kinds.map(kind=>({scope:{namespace:`deployment:${namespace}`,owner},kind})));
  for (const item of plan) await importKnowledgeDraft(env,item.scope,item.kind,item.id,item.value,fetcher);
  return verifyKnowledgeMigrationDraft(env,domains,plan,fetcher);
}
