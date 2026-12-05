/**
 * Pure planning helper for a future *fenced* Agent-knowledge migration.
 * No D1 reads, writes, SQL installation or routing are performed here.
 * The caller must obtain a complete, authoritative snapshot and identity map;
 * this helper cannot establish either property.
 */
import type { KnowledgeKind } from './agentKnowledgeSupabaseDraft';

type Memory = { id: number; username: string; scope: 'user' | 'org'; content: string; created_at: string };
type Context = { scope: string; text: string; updated_at: string };
type Guardrail = { id: number; rule: string; active: number; created_at: string };
type ToolPref = { tool: string; enabled: number; updated_at: string };
type Doc = { id: number; name: string; content: string; chars: number; created_at: string };
export type KnowledgeSnapshotDraft = { memory: Memory[]; context: Context[]; guardrails: Guardrail[]; toolPrefs: ToolPref[]; docs: Doc[] };
export type KnowledgeMigrationItemDraft = { scope: { namespace: string; owner: string }; kind: KnowledgeKind; id: string; value: string };

function invalid(): never { throw new Error('Invalid or incomplete knowledge snapshot'); }
function positive(n: unknown): n is number { return typeof n === 'number' && Number.isSafeInteger(n) && n > 0; }
function text(s: unknown): s is string { return typeof s === 'string'; }
function bit(n: unknown): boolean { return n === 0 || n === 1; }
function account(s: unknown): s is string { return typeof s === 'string' && /^(?:owner|user:[1-9][0-9]*)$/.test(s); }

/** Output contains plaintext and must not be logged or persisted unencrypted. */
export async function planKnowledgeMigrationDraft(namespace: string, snapshot: KnowledgeSnapshotDraft, identities: Record<string, string>): Promise<KnowledgeMigrationItemDraft[]> {
  if (!/^[a-f0-9]{32}$/.test(namespace) || !snapshot || !identities || typeof identities !== 'object') invalid();
  for (const entries of [snapshot.memory, snapshot.context, snapshot.guardrails, snapshot.toolPrefs, snapshot.docs]) if (!Array.isArray(entries)) invalid();
  const ns = `deployment:${namespace}`;
  const usersById = new Map<string, string>();
  const pending: { owner: string; kind: KnowledgeKind; key: string; value: string }[] = [];
  const push = (owner: string, kind: KnowledgeKind, key: string, value: object) => {
    const encoded = JSON.stringify(value);
    if (encoded.length > 100000) invalid();
    pending.push({owner,kind,key,value:encoded});
  };
  for (const r of snapshot.memory) {
    if (!r || !positive(r.id) || !text(r.username) || !r.username || (r.scope !== 'org' && r.scope !== 'user') || !text(r.content) || !text(r.created_at)) invalid();
    const owner = r.scope === 'org' ? 'org' : identities[r.username];
    if (r.scope === 'user') {
      if (!account(owner)) invalid();
      const prior = usersById.get(owner);
      if (prior !== undefined && prior !== r.username) invalid();
      usersById.set(owner, r.username);
    }
    push(owner,'memory',String(r.id),{id:r.id,username:r.username,scope:r.scope,content:r.content,created_at:r.created_at});
  }
  for (const r of snapshot.context) {
    if (!r || r.scope !== 'org' || !text(r.text) || !text(r.updated_at)) invalid();
    push('org','context','org',{scope:r.scope,text:r.text,updated_at:r.updated_at});
  }
  for (const r of snapshot.guardrails) {
    if (!r || !positive(r.id) || !text(r.rule) || !bit(r.active) || !text(r.created_at)) invalid();
    push('org','guardrail',String(r.id),{id:r.id,rule:r.rule,active:r.active,created_at:r.created_at});
  }
  for (const r of snapshot.toolPrefs) {
    if (!r || !text(r.tool) || !r.tool || !bit(r.enabled) || !text(r.updated_at)) invalid();
    push('org','tool_pref',r.tool,{tool:r.tool,enabled:r.enabled,updated_at:r.updated_at});
  }
  for (const r of snapshot.docs) {
    if (!r || !positive(r.id) || !text(r.name) || !text(r.content) || !Number.isSafeInteger(r.chars) || r.chars < 0 || !text(r.created_at)) invalid();
    push('org','doc',String(r.id),{id:r.id,name:r.name,content:r.content,chars:r.chars,created_at:r.created_at});
  }
  const seen = new Set<string>();
  // A duplicate source key is invalid even if its rows map to different users.
  for (const item of pending) { const key=JSON.stringify([item.kind,item.key]); if (seen.has(key)) invalid(); seen.add(key); }
  const result = await Promise.all(pending.map(async item => {
    const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['atlas-agent-knowledge-migration-v1',ns,item.kind,item.key])));
    const id = Array.from(new Uint8Array(bytes).slice(0,16), n => n.toString(16).padStart(2,'0')).join('');
    return {scope:{namespace:ns,owner:item.owner},kind:item.kind,id,value:item.value};
  }));
  const ids = new Set<string>();
  for (const item of result) { if (ids.has(item.id)) invalid(); ids.add(item.id); }
  return result;
}
