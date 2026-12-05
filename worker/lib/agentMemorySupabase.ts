/** Production Agent personal/organization memory storage, enabled explicitly.
 * The existing D1 memory is intentionally not imported or deleted. Scope comes
 * from an authenticated active account and a deployment-specific namespace. */
import type { Env } from '../env';
import { resolveAgentQuotaIdentity } from './agentQuotaIdentity';
import { pageKnowledgeDraft, getKnowledgeDraft, putKnowledgeDraft, deleteKnowledgeDraft } from './agentKnowledgeSupabaseDraft';
import { AgentStorageUnavailable } from './agentSupabaseDraft';

type Memory = { id:number; username:string; scope:'user'|'org'; content:string; created_at:string };
type Session = { username:string; role:string };
export function useSupabaseAgentMemory(env: Env): boolean {
  return env.ENVIRONMENT === 'production' && env.ATLAS_DEMO !== '1' && env.AGENT_MEMORY_STORAGE === 'supabase';
}
async function scopes(env: Env, session: Session) {
  const {account} = await resolveAgentQuotaIdentity(env,session);
  const namespace=`deployment:${env.AGENT_QUOTA_NAMESPACE}`;
  return {personal:{namespace,owner:account},org:{namespace,owner:'org'}};
}
const itemId = (id:number) => id.toString(16).padStart(32,'0');
function decode(row:{id:string;value:string}, expected:'user'|'org'): Memory {
  let value:any;
  try { value=JSON.parse(row.value); } catch { throw new AgentStorageUnavailable(); }
  if (!value || !Number.isSafeInteger(value.id) || value.id<1 || itemId(value.id)!==row.id || value.scope!==expected || typeof value.username!=='string' || !value.username || typeof value.content!=='string' || !value.content || value.content.length>500 || typeof value.created_at!=='string' || !Number.isFinite(Date.parse(value.created_at))) throw new AgentStorageUnavailable();
  return {id:value.id,username:value.username,scope:value.scope,content:value.content,created_at:value.created_at};
}
export async function listSupabaseAgentMemory(env:Env,session:Session,fetcher:typeof fetch=fetch):Promise<Memory[]> {
  const scope=await scopes(env,session); let count=0,bytes=0;
  const read=async (owner:typeof scope.org,kind:'user'|'org') => {
    const out:Memory[]=[];let cursor:string|null=null;
    for (;;) {
      const rows=await pageKnowledgeDraft(env,owner,'memory',cursor,fetcher);
      for (const row of rows) {
        if (++count>5000 || (bytes+=new TextEncoder().encode(row.value).length)>2_000_000) throw new AgentStorageUnavailable();
        out.push(decode(row,kind));
      }
      if(rows.length<50) return out;
      cursor=rows[rows.length-1].id;
    }
  };
  const [personal,org]=await Promise.all([read(scope.personal,'user'),read(scope.org,'org')]);
  const ids=new Set<number>();
  for(const row of [...personal,...org]) { if(ids.has(row.id)) throw new AgentStorageUnavailable();ids.add(row.id); }
  return [...personal,...org].sort((a,b)=>b.id-a.id).slice(0,120);
}
export async function addSupabaseAgentMemory(env:Env,session:Session,content:string,kind:'user'|'org',fetcher:typeof fetch=fetch):Promise<Memory> {
  if(kind==='org' && session.role!=='owner' && session.role!=='admin') throw new AgentStorageUnavailable();
  const clean=String(content||'').trim().slice(0,500);if(!clean) throw new Error('MEMORY_EMPTY');
  const scope=await scopes(env,session);
  // 41-bit current milliseconds plus 12 random bits fits JS safe integers.
  // Create-only CAS refuses the rare collision; unknown outcomes are not retried.
  const id=Date.now()*4096+(crypto.getRandomValues(new Uint16Array(1))[0]&4095);
  if(!Number.isSafeInteger(id)) throw new AgentStorageUnavailable();
  const row:Memory={id,username:session.username.toLowerCase(),scope:kind,content:clean,created_at:new Date().toISOString()};
  await putKnowledgeDraft(env,kind==='user'?scope.personal:scope.org,'memory',itemId(id),JSON.stringify(row),null,fetcher);
  return row;
}
export async function deleteSupabaseAgentMemory(env:Env,session:Session,id:number,fetcher:typeof fetch=fetch):Promise<boolean> {
  if(!Number.isSafeInteger(id)||id<1) return false;
  const scope=await scopes(env,session);
  // A non-admin can never look up or delete org memory. Admins can delete their
  // own personal or shared memory, not another user's private domain.
  for(const [owner,kind] of [[scope.personal,'user'],...((session.role==='owner'||session.role==='admin')?[[scope.org,'org']]:[])] as Array<[typeof scope.personal,'user'|'org']>) {
    const found=await getKnowledgeDraft(env,owner,'memory',itemId(id),fetcher);
    if(found) { decode(found,kind);await deleteKnowledgeDraft(env,owner,'memory',found.id,found.version,fetcher);return true; }
  }
  return false;
}

/** Fresh org context and tool restrictions; never fall back to legacy D1. */
export function useSupabaseAgentSharedConfig(env:Env):boolean {
  return env.ENVIRONMENT==='production' && env.ATLAS_DEMO!=='1' && env.AGENT_SHARED_CONFIG_STORAGE==='supabase';
}
async function configId(kind:'context'|'tool_pref',name:string):Promise<string> {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['atlas-agent-config-v1',kind,name])));
  return Array.from(new Uint8Array(digest).slice(0,16),b=>b.toString(16).padStart(2,'0')).join('');
}
function parseConfig(value:string):any {
  try {const parsed=JSON.parse(value);if(!parsed || typeof parsed!=='object' || Array.isArray(parsed)) throw Error();return parsed;}
  catch {throw new AgentStorageUnavailable();}
}
export async function readSupabaseAgentSharedConfig(env:Env,session:Session,fetcher:typeof fetch=fetch):Promise<{context:string;toolPrefs:Record<string,0|1>}> {
  const {org}=await scopes(env,session);
  const contextId=await configId('context','org');
  const contextRow=await getKnowledgeDraft(env,org,'context',contextId,fetcher);
  const rows:Awaited<ReturnType<typeof pageKnowledgeDraft>>=[];
  let cursor:string|null=null;
  for (;;) {
    const page=await pageKnowledgeDraft(env,org,'tool_pref',cursor,fetcher);
    rows.push(...page);
    if(rows.length>500) throw new AgentStorageUnavailable();
    if(page.length<50) break;
    cursor=page[page.length-1].id;
  }
  let context='';
  if(contextRow) {const row=parseConfig(contextRow.value);if(row.scope!=='org'||typeof row.text!=='string'||row.text.length>4000) throw new AgentStorageUnavailable();context=row.text;}
  const toolPrefs:Record<string,0|1>=Object.create(null);
  for(const item of rows) {
    const row=parseConfig(item.value);
    if(typeof row.tool!=='string'||!row.tool||row.tool.length>80||(row.enabled!==0&&row.enabled!==1)||Object.hasOwn(toolPrefs,row.tool)||item.id!==await configId('tool_pref',row.tool)) throw new AgentStorageUnavailable();
    toolPrefs[row.tool]=row.enabled;
  }
  return {context,toolPrefs};
}
export async function setSupabaseAgentSharedConfig(env:Env,session:Session,kind:'context'|'tool_pref',name:string,value:string|boolean,fetcher:typeof fetch=fetch):Promise<void> {
  if(session.role!=='owner'&&session.role!=='admin') throw new AgentStorageUnavailable();
  if(kind==='context' ? (name!=='org'||typeof value!=='string') : (!name||name.length>80||typeof value!=='boolean')) throw new AgentStorageUnavailable();
  const {org}=await scopes(env,session),id=await configId(kind,name);
  const existing=await getKnowledgeDraft(env,org,kind,id,fetcher);
  const payload=kind==='context'?{scope:'org',text:(value as string).slice(0,4000)}:{tool:name,enabled:value?1:0};
  // Read + CAS: concurrent edits conflict instead of overwriting each other.
  await putKnowledgeDraft(env,org,kind,id,JSON.stringify(payload),existing?.version??null,fetcher);
}
