import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { loadAgentKnowledge } from '../lib/agent-knowledge';
import type { Env } from '../env';
import { planKnowledgeMigrationDraft, type KnowledgeSnapshotDraft } from '../lib/agentKnowledgeMigrationDraft';
import { deleteKnowledgeDraft, importKnowledgeDraft } from '../lib/agentKnowledgeSupabaseDraft';
import { readAgentKnowledgeSupabaseDraft } from '../lib/agentKnowledgeReadSupabaseDraft';
import { importKnowledgePreview } from '../lib/agentKnowledgeImportPreview';

it('reads paginated, encrypted and scoped migration data and refuses malformed or incomplete reads',async()=>{
 const db=new PGlite();
 try {
  await db.exec('create role anon; create role authenticated; create role service_role');
  await db.exec(readFileSync('supabase/agent-knowledge-draft.sql','utf8'));
  const env={SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test',AGENT_HISTORY_ENCRYPTION_KEY:btoa(String.fromCharCode(...new Uint8Array(32).fill(42)))} as Env;
  let pages=0,offline=false,puts=0,failAfter=Infinity;
  const fetcher:typeof fetch=async(url,init)=>{
   if(offline)throw Error('offline');
   const name=String(url).split('/').pop()!,b=JSON.parse(String(init?.body));
   if(name==='atlas_agent_knowledge_put' && ++puts > failAfter) throw Error('interrupted');
   const args:Record<string,unknown[]>={atlas_agent_knowledge_put:[b.p_namespace,b.p_owner,b.p_id,b.p_kind,b.p_ciphertext,b.p_version],atlas_agent_knowledge_get:[b.p_namespace,b.p_owner,b.p_kind,b.p_id],atlas_agent_knowledge_page:[b.p_namespace,b.p_owner,b.p_kind,b.p_after,b.p_limit],atlas_agent_knowledge_delete:[b.p_namespace,b.p_owner,b.p_id,b.p_kind,b.p_version]};
   if(!args[name])throw Error('unexpected RPC');if(name.endsWith('_page'))pages++;
   return Response.json((await db.query<any>(`select public.${name}(${args[name].map((_,i)=>`$${i+1}`).join(',')}) v`,args[name])).rows[0].v);
  };
  const snapshot:KnowledgeSnapshotDraft={
   memory:[...Array.from({length:51},(_,i)=>({id:i+1,username:'alice',scope:'user' as const,content:`private-${i}`,created_at:'date'})),{id:52,username:'alice',scope:'org',content:'shared',created_at:'date'},{id:53,username:'bob',scope:'user',content:'other-private',created_at:'date'}],
   context:[{scope:'org',text:'context',updated_at:'date'}],guardrails:[{id:1,rule:'active',active:1,created_at:'date'},{id:2,rule:'inactive',active:0,created_at:'date'}],toolPrefs:[{tool:'stock',enabled:0,updated_at:'date'}],docs:[{id:1,name:'doc',content:'text',chars:4,created_at:'date'}],
  };
  const namespace='a'.repeat(32), plan=await planKnowledgeMigrationDraft(namespace,snapshot,{alice:'user:7',bob:'user:8'});
  await expect(importKnowledgePreview(env,namespace,snapshot,{alice:'user:7',bob:'user:8'},fetcher)).rejects.toThrow('preview import unavailable');
  const previewEnv={...env,ENVIRONMENT:'agent-storage-test',AGENT_STORAGE_PREVIEW:'1',AGENT_KNOWLEDGE_PREVIEW:'1'} as Env;
  await expect(importKnowledgePreview({...previewEnv,ENVIRONMENT:'production'} as Env,namespace,snapshot,{alice:'user:7',bob:'user:8'},fetcher)).rejects.toThrow();
  await expect(importKnowledgePreview({...previewEnv,ATLAS_DEMO:'1'} as Env,namespace,snapshot,{alice:'user:7',bob:'user:8'},fetcher)).rejects.toThrow();
  failAfter=3;
  await expect(importKnowledgePreview(previewEnv,'b'.repeat(32),snapshot,{alice:'user:7',bob:'user:8'},fetcher)).rejects.toThrow();
  failAfter=Infinity;
  expect(await importKnowledgePreview(previewEnv,'b'.repeat(32),snapshot,{alice:'user:7',bob:'user:8'},fetcher)).toEqual({items:plan.length,domains:15});
  expect(await importKnowledgePreview(previewEnv,namespace,snapshot,{alice:'user:7',bob:'user:8'},fetcher)).toEqual({items:plan.length,domains:15});
  expect(await importKnowledgePreview(previewEnv,namespace,snapshot,{alice:'user:7',bob:'user:8'},fetcher)).toEqual({items:plan.length,domains:15});
  await expect(importKnowledgePreview(previewEnv,namespace,snapshot,{alice:'user:7',bob:'user:7'},fetcher)).rejects.toThrow();
  pages=0;
  const result=await readAgentKnowledgeSupabaseDraft(env,`deployment:${namespace}`,'user:7',fetcher);
  expect(result.memory).toHaveLength(52);expect(result.memory[0]).toMatchObject({id:52,scope:'org'});expect(JSON.stringify(result)).not.toContain('other-private');
  expect(result.context).toBe('context');expect(result.guardrails.map(r=>r.rule)).toEqual(['active']);expect(result.toolPrefs.stock).toBe(0);expect(result.docs[0].name).toBe('doc');expect(pages).toBe(7);
  expect((await readAgentKnowledgeSupabaseDraft(env,`deployment:${namespace}`,'user:8',fetcher)).memory.map(r=>r.content)).toEqual(['other-private','shared']);
  // Compare the imported projection with actual legacy D1 query semantics.
  const sqlite=new DatabaseSync(':memory:');
  try {
   const d1:any={prepare(sql:string){let args:any[]=[];return {bind(...values:any[]){args=values;return this;},async run(){sqlite.prepare(sql).run(...args);return {success:true};},async first(){return sqlite.prepare(sql).get(...args)||null;},async all(){return {success:true,results:sqlite.prepare(sql).all(...args)};}};},async batch(statements:any[]){return Promise.all(statements.map(s=>s.run()));}};
   await loadAgentKnowledge(d1,'alice');
   for(const r of snapshot.memory)sqlite.prepare('insert into agent_memory(id,username,scope,content,created_at) values(?,?,?,?,?)').run(r.id,r.username,r.scope,r.content,r.created_at);
   for(const r of snapshot.context)sqlite.prepare('insert into agent_context(scope,text,updated_at) values(?,?,?)').run(r.scope,r.text,r.updated_at);
   for(const r of snapshot.guardrails)sqlite.prepare('insert into agent_guardrails(id,rule,active,created_at) values(?,?,?,?)').run(r.id,r.rule,r.active,r.created_at);
   for(const r of snapshot.toolPrefs)sqlite.prepare('insert into agent_tool_prefs(tool,enabled,updated_at) values(?,?,?)').run(r.tool,r.enabled,r.updated_at);
   for(const r of snapshot.docs)sqlite.prepare('insert into agent_docs(id,name,content,chars,created_at) values(?,?,?,?,?)').run(r.id,r.name,r.content,r.chars,r.created_at);
   expect(result).toEqual(await loadAgentKnowledge(d1,'alice'));
   expect(await readAgentKnowledgeSupabaseDraft(env,`deployment:${namespace}`,'user:8',fetcher)).toEqual(await loadAgentKnowledge(d1,'bob'));
  } finally {sqlite.close();}

  const scope={namespace:`deployment:${namespace}`,owner:'org'};
  await importKnowledgeDraft(env,scope,'tool_pref','f'.repeat(32),JSON.stringify({tool:'stock',enabled:1,updated_at:'date'}),fetcher);
  await expect(readAgentKnowledgeSupabaseDraft(env,scope.namespace,'user:7',fetcher)).rejects.toThrow();
  await expect(importKnowledgePreview(previewEnv,namespace,snapshot,{alice:'user:7',bob:'user:8'},fetcher)).rejects.toThrow();
  await deleteKnowledgeDraft(env,scope,'tool_pref','f'.repeat(32),'1',fetcher);
  for(let i=0;i<40;i++) await importKnowledgeDraft(env,scope,'guardrail',(100+i).toString(16).padStart(32,'0'),JSON.stringify({id:100+i,rule:'active rule',active:1,created_at:'date'}),fetcher);
  await expect(readAgentKnowledgeSupabaseDraft(env,scope.namespace,'user:7',fetcher)).rejects.toThrow();
  await expect(readAgentKnowledgeSupabaseDraft(env,scope.namespace,'../other',fetcher)).rejects.toThrow();
  offline=true;await expect(readAgentKnowledgeSupabaseDraft(env,scope.namespace,'user:7',fetcher)).rejects.toThrow();
 } finally {await db.close();}
});
