/** Encrypted Agent knowledge experiment. Not connected to routes or migration. */
import type { Env } from '../env';
import { supabaseJournalConfig } from './journalSupabase';
import { decryptAgentPayload, encryptAgentPayload } from '../../experiments/agent-storage/crypto';
import { AgentStorageConflict, AgentStorageUnavailable } from './agentSupabaseDraft';

export type KnowledgeKind = 'memory' | 'context' | 'guardrail' | 'tool_pref' | 'doc';
type Scope = { namespace: string; owner: string };
type RecordValue = { id: string; version: string; value: string };
const kinds = new Set<KnowledgeKind>(['memory', 'context', 'guardrail', 'tool_pref', 'doc']);
function checkScope(scope: Scope, kind: KnowledgeKind): void {
  if (!/^[a-zA-Z0-9:_-]{1,128}$/.test(scope.namespace) || !/^[a-zA-Z0-9:_-]{1,128}$/.test(scope.owner) || !kinds.has(kind)) throw new AgentStorageUnavailable();
}
function validId(id: unknown): id is string { return typeof id === 'string' && /^[a-f0-9]{32}$/.test(id); }
function validVersion(version: unknown): version is string { return typeof version === 'string' && /^[1-9][0-9]{0,19}$/.test(version); }
function context(scope: Scope, kind: KnowledgeKind): string { return JSON.stringify(['agent-knowledge-v1', scope.namespace, scope.owner, kind]); }
async function rpc(env: Env, name: 'atlas_agent_knowledge_get' | 'atlas_agent_knowledge_page' | 'atlas_agent_knowledge_put' | 'atlas_agent_knowledge_delete', body: object, fetcher: typeof fetch): Promise<any> {
  let config: ReturnType<typeof supabaseJournalConfig>;
  try { config = supabaseJournalConfig(env); } catch { throw new AgentStorageUnavailable('configuration'); }
  const headers: Record<string, string> = { apikey: config.key, 'content-type': 'application/json' };
  if (!config.key.startsWith('sb_secret_')) headers.Authorization = `Bearer ${config.key}`;
  let res: Response;
  try { res = await fetcher(`${config.base}/rest/v1/rpc/${name}`, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(8000) }); }
  catch { throw new AgentStorageUnavailable('network'); }
  if (!res.ok) throw new AgentStorageUnavailable(res.status === 401 || res.status === 403 ? 'access_denied' : res.status === 404 ? 'endpoint_unavailable' : 'upstream');
  try { return await res.json(); } catch { throw new AgentStorageUnavailable('invalid_response'); }
}
function keyFor(env: Env): string { const key = String(env.AGENT_HISTORY_ENCRYPTION_KEY || ''); if (!key) throw new AgentStorageUnavailable('configuration'); return key; }

/** Scope must come from trusted authenticated server state, not request parameters. */
export async function putKnowledgeDraft(env: Env, scope: Scope, kind: KnowledgeKind, id: string, value: string, version: string | null, fetcher: typeof fetch = fetch): Promise<string> {
  checkScope(scope, kind);
  if (!validId(id) || (version !== null && !validVersion(version)) || typeof value !== 'string' || !value || value.length > 100000) throw new AgentStorageUnavailable();
  const ciphertext = await encryptAgentPayload(keyFor(env), context(scope, kind), id, value);
  if (ciphertext.length > 250000) throw new AgentStorageUnavailable();
  const result = await rpc(env, 'atlas_agent_knowledge_put', { p_namespace: scope.namespace, p_owner: scope.owner, p_id: id, p_kind: kind, p_ciphertext: ciphertext, p_version: version }, fetcher);
  if (result?.ok === false && result.conflict === true) throw new AgentStorageConflict();
  if (result?.ok !== true || !validVersion(result.version)) throw new AgentStorageUnavailable();
  return result.version;
}
export async function pageKnowledgeDraft(env: Env, scope: Scope, kind: KnowledgeKind, after: string | null = null, fetcher: typeof fetch = fetch): Promise<RecordValue[]> {
  checkScope(scope, kind); if (after !== null && !validId(after)) throw new AgentStorageUnavailable();
  const rows = await rpc(env, 'atlas_agent_knowledge_page', { p_namespace: scope.namespace, p_owner: scope.owner, p_kind: kind, p_after: after, p_limit: 50 }, fetcher);
  if (!Array.isArray(rows) || rows.length > 50 || rows.some((row, index) => !validId(row?.id) || !validVersion(row?.version) || typeof row?.ciphertext !== 'string' || row.ciphertext.length > 250000 || (index === 0 ? after !== null && row.id <= after : row.id <= rows[index - 1].id))) throw new AgentStorageUnavailable();
  try { return await Promise.all(rows.map(async row => ({ id: row.id, version: row.version, value: await decryptAgentPayload(keyFor(env), context(scope, kind), row.id, row.ciphertext) }))); }
  catch { throw new AgentStorageUnavailable(); }
}
export async function deleteKnowledgeDraft(env: Env, scope: Scope, kind: KnowledgeKind, id: string, version: string, fetcher: typeof fetch = fetch): Promise<void> {
  checkScope(scope, kind); if (!validId(id) || !validVersion(version)) throw new AgentStorageUnavailable();
  const result = await rpc(env, 'atlas_agent_knowledge_delete', { p_namespace: scope.namespace, p_owner: scope.owner, p_id: id, p_kind: kind, p_version: version }, fetcher);
  if (result?.ok === false && result.conflict === true) throw new AgentStorageConflict();
  if (result?.ok !== true) throw new AgentStorageUnavailable();
}

/** Exact lookup is used only with a trusted scope and ID; a tombstone is absent. */
export async function getKnowledgeDraft(env: Env, scope: Scope, kind: KnowledgeKind, id: string, fetcher: typeof fetch = fetch): Promise<RecordValue | null> {
  checkScope(scope, kind); if (!validId(id)) throw new AgentStorageUnavailable();
  const row = await rpc(env, 'atlas_agent_knowledge_get', { p_namespace: scope.namespace, p_owner: scope.owner, p_kind: kind, p_id: id }, fetcher);
  if (row === null) return null;
  if (row?.id !== id || !validVersion(row?.version) || typeof row?.ciphertext !== 'string' || row.ciphertext.length > 250000) throw new AgentStorageUnavailable();
  try { return { id, version: row.version, value: await decryptAgentPayload(keyFor(env), context(scope, kind), id, row.ciphertext) }; }
  catch { throw new AgentStorageUnavailable(); }
}

/**
 * Experimental create-only import reconciliation. Never overwrites or revives a
 * record. Same-content reconciliation is safe only for a deterministic ID and
 * a fully fenced, authoritative source snapshot. No migration uses this yet.
 */
export async function importKnowledgeDraft(env: Env, scope: Scope, kind: KnowledgeKind, id: string, value: string, fetcher: typeof fetch = fetch): Promise<string> {
  try { return await putKnowledgeDraft(env, scope, kind, id, value, null, fetcher); }
  catch (error) {
    if (!(error instanceof AgentStorageConflict) && !(error instanceof AgentStorageUnavailable)) throw error;
    // Unknown outcomes and conflicts are reconciled by reading, never by
    // overwriting. An absent/tombstoned item is not proof a retry is safe.
    const existing = await getKnowledgeDraft(env, scope, kind, id, fetcher);
    if (existing && existing.value === value) return existing.version;
    if (existing) throw new AgentStorageConflict();
    throw error;
  }
}
