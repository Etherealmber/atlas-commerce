/**
 * Experimental read projection for the encrypted knowledge migration. NOT
 * connected to routes. Identity and deployment scope must be derived from a
 * verified session; the caller must fence writes to obtain a consistent view.
 * This does not migrate data or establish authorization by itself.
 */
import type { Env } from '../env';
import { pageKnowledgeDraft, type KnowledgeKind } from './agentKnowledgeSupabaseDraft';
import { AgentStorageUnavailable } from './agentSupabaseDraft';

const MAX_ITEMS = 5000;
const MAX_BYTES = 10_000_000;
const encoder = new TextEncoder();
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const text = (s: unknown): s is string => typeof s === 'string';
const bit = (n: unknown) => n === 0 || n === 1;
function fail(): never { throw new AgentStorageUnavailable('invalid_response'); }

type Knowledge = {
  memory: { id:number; username:string; scope:'user'|'org'; content:string; created_at:string }[];
  context: string;
  guardrails: { id:number; rule:string; active:number; created_at:string }[];
  toolPrefs: Record<string, 0|1>;
  docs: { id:number; name:string; content:string; chars:number; created_at:string }[];
};

export async function readAgentKnowledgeSupabaseDraft(env: Env, namespace: string, account: string, fetcher: typeof fetch = fetch): Promise<Knowledge> {
  if (typeof namespace !== 'string' || typeof account !== 'string' || !/^deployment:[a-f0-9]{32}$/.test(namespace) || !/^(?:owner|user:[1-9][0-9]*)$/.test(account)) fail();
  let count = 0, bytes = 0;
  const read = async (owner: string, kind: KnowledgeKind): Promise<any[]> => {
    const values: any[] = []; let after: string | null = null;
    for (;;) {
      const page = await pageKnowledgeDraft(env,{namespace,owner},kind,after,fetcher);
      for (const item of page) {
        if (++count > MAX_ITEMS) fail();
        bytes += encoder.encode(item.value).length; if (bytes > MAX_BYTES) fail();
        let value: any;
        try { value = JSON.parse(item.value); } catch { fail(); }
        if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
        values.push(value);
      }
      if (page.length < 50) break;
      after = page[page.length - 1].id;
    }
    return values;
  };
  const [personal, org, contexts, guardrails, prefs, docs] = await Promise.all([
    read(account,'memory'),read('org','memory'),read('org','context'),read('org','guardrail'),read('org','tool_pref'),read('org','doc'),
  ]);
  const memory: Knowledge['memory'] = [];
  const seenMemory = new Set<number>();
  for (const [rows,scope] of [[personal,'user'],[org,'org']] as const) for (const row of rows) {
    if (!positive(row.id) || seenMemory.has(row.id) || row.scope !== scope || !text(row.username) || !row.username || !text(row.content) || !text(row.created_at)) fail();
    seenMemory.add(row.id); memory.push({id:row.id,username:row.username,scope,content:row.content,created_at:row.created_at});
  }
  if (contexts.length > 1 || contexts.some(r => r.scope !== 'org' || !text(r.text) || !text(r.updated_at))) fail();
  const seenGuardrails = new Set<number>();
  const active: Knowledge['guardrails'] = [];
  for (const row of guardrails) {
    if (!positive(row.id) || seenGuardrails.has(row.id) || !text(row.rule) || !bit(row.active) || !text(row.created_at)) fail();
    seenGuardrails.add(row.id);
    if (row.active === 1) active.push({id:row.id,rule:row.rule,active:1,created_at:row.created_at});
  }
  if (active.length > 40) fail();
  const toolPrefs: Knowledge['toolPrefs'] = Object.create(null);
  for (const row of prefs) {
    if (!text(row.tool) || !row.tool || !bit(row.enabled) || !text(row.updated_at) || Object.hasOwn(toolPrefs,row.tool)) fail();
    toolPrefs[row.tool] = row.enabled;
  }
  const seenDocs = new Set<number>();
  const documents: Knowledge['docs'] = [];
  for (const row of docs) {
    if (!positive(row.id) || seenDocs.has(row.id) || !text(row.name) || !text(row.content) || !Number.isSafeInteger(row.chars) || row.chars < 0 || !text(row.created_at)) fail();
    seenDocs.add(row.id);documents.push({id:row.id,name:row.name,content:row.content,chars:row.chars,created_at:row.created_at});
  }
  return {memory:memory.sort((a,b)=>b.id-a.id).slice(0,120),context:contexts[0]?.text ?? '',guardrails:active.sort((a,b)=>a.id-b.id),toolPrefs,docs:documents.sort((a,b)=>b.id-a.id).slice(0,40)};
}
