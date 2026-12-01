/** Fresh-start production guardrails and documents. Encrypted in Supabase;
 * legacy D1 rows are left untouched and never used when selected. */
import type { Env } from '../env';
import { resolveAgentQuotaIdentity } from './agentQuotaIdentity';
import { getKnowledgeDraft, pageKnowledgeDraft, putKnowledgeDraft, deleteKnowledgeDraft, type KnowledgeKind } from './agentKnowledgeSupabaseDraft';
import { AgentStorageUnavailable } from './agentSupabaseDraft';

type Session={username:string;role:string};
type Guardrail={id:number;rule:string;active:number;created_at:string};
type Doc={id:number;name:string;content:string;chars:number;created_at:string};
type Kind='guardrail'|'doc';
export function useSupabaseAgentDocuments(env:Env):boolean {
  return env.ENVIRONMENT==='production' && env.ATLAS_DEMO!=='1' && env.AGENT_DOCUMENTS_STORAGE==='supabase';
}
async function orgScope(env:Env,session:Session,write=false) {
  if(write && session.role!=='owner' && session.role!=='admin') throw new AgentStorageUnavailable();
  await resolveAgentQuotaIdentity(env,session);
  return {namespace:`deployment:${env.AGENT_QUOTA_NAMESPACE}`,owner:'org'};
}
function itemId(id:number):string { return id.toString(16).padStart(32,'0'); }
function newId():number {
  const n=Date.now()*4096+(crypto.getRandomValues(new Uint16Array(1))[0]&4095);
  if(!Number.isSafeInteger(n)) throw new AgentStorageUnavailable();return n;
}
function decode(item:{id:string;value:string},kind:Kind):Guardrail|Doc {
  let value:any;try {value=JSON.parse(item.value);} catch {throw new AgentStorageUnavailable();}
  if(!value || typeof value!=='object' || !Number.isSafeInteger(value.id) || value.id<1 || itemId(value.id)!==item.id || typeof value.created_at!=='string' || !Number.isFinite(Date.parse(value.created_at))) throw new AgentStorageUnavailable();
  if(kind==='guardrail') {
    if(typeof value.rule!=='string'||!value.rule||value.rule.length>300||(value.active!==0&&value.active!==1)) throw new AgentStorageUnavailable();
    return {id:value.id,rule:value.rule,active:value.active,created_at:value.created_at};
  }
  if(typeof value.name!=='string'||value.name.length>120||typeof value.content!=='string'||!value.content||value.content.length>20000||value.chars!==value.content.length) throw new AgentStorageUnavailable();
  return {id:value.id,name:value.name,content:value.content,chars:value.chars,created_at:value.created_at};
}
async function readAll(env:Env,scope:{namespace:string;owner:string},kind:Kind,fetcher:typeof fetch) {
  let cursor:string|null=null,bytes=0;const rows:(Guardrail|Doc)[]=[];
  for (;;) {
    const page=await pageKnowledgeDraft(env,scope,kind as KnowledgeKind,cursor,fetcher);
    for(const row of page) { bytes+=new TextEncoder().encode(row.value).length;if(rows.length>=5000||bytes>10_000_000) throw new AgentStorageUnavailable();rows.push(decode(row,kind)); }
    if(page.length<50) return rows;
    cursor=page[page.length-1].id;
  }
}
export async function readSupabaseAgentDocuments(env:Env,session:Session,forAdminSettings:boolean,fetcher:typeof fetch=fetch) {
  const scope=await orgScope(env,session);
  const [rules,docs]=await Promise.all([readAll(env,scope,'guardrail',fetcher),readAll(env,scope,'doc',fetcher)]);
  const guardrails=rules as Guardrail[], documents=docs as Doc[];
  const active=guardrails.filter(r=>r.active===1).sort((a,b)=>a.id-b.id);
  if(!forAdminSettings && active.length>40) throw new AgentStorageUnavailable();
  const ordered=guardrails.sort((a,b)=>b.active-a.active||a.id-b.id);
  return {guardrails:forAdminSettings?ordered.slice(0,200):active,guardrailsTruncated:forAdminSettings && ordered.length>200,docs:documents.sort((a,b)=>b.id-a.id).slice(0,40)};
}
export async function addSupabaseAgentDocument(env:Env,session:Session,kind:Kind,input:{rule?:string;name?:string;content?:string},fetcher:typeof fetch=fetch):Promise<Guardrail|Doc> {
  const scope=await orgScope(env,session,true),id=newId(),created_at=new Date().toISOString();
  let value:Guardrail|Doc;
  if(kind==='guardrail') {const rule=String(input.rule||'').trim().slice(0,300);if(!rule) throw Error('GUARDRAIL_EMPTY');value={id,rule,active:1,created_at};}
  else {const name=String(input.name||'Document').trim().slice(0,120),content=String(input.content||'').trim().slice(0,20000);if(!content) throw Error('DOC_EMPTY');value={id,name,content,chars:content.length,created_at};}
  await putKnowledgeDraft(env,scope,kind,itemId(id),JSON.stringify(value),null,fetcher);
  return value;
}
export async function changeSupabaseAgentDocument(env:Env,session:Session,kind:Kind,id:number,active:boolean|null,fetcher:typeof fetch=fetch):Promise<boolean> {
  const scope=await orgScope(env,session,true);
  if(!Number.isSafeInteger(id)||id<1) return false;
  if(active!==null && kind!=='guardrail') throw new AgentStorageUnavailable();
  const existing=await getKnowledgeDraft(env,scope,kind,itemId(id),fetcher);
  if(!existing) return false;
  const row=decode(existing,kind);
  if(active===null) await deleteKnowledgeDraft(env,scope,kind,existing.id,existing.version,fetcher);
  else await putKnowledgeDraft(env,scope,kind,existing.id,JSON.stringify({...row,active:active?1:0}),existing.version,fetcher);
  return true;
}
