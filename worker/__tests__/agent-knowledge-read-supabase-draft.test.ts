import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import type { Env } from '../env';
import { planKnowledgeMigrationDraft, type KnowledgeSnapshotDraft } from '../lib/agentKnowledgeMigrationDraft';
import { importKnowledgeDraft } from '../lib/agentKnowledgeSupabaseDraft';
import { readAgentKnowledgeSupabaseDraft } from '../lib/agentKnowledgeReadSupabaseDraft';

it('reads paginated, encrypted and scoped migration data and refuses malformed or incomplete reads',async()=>{
 const db=new PGlite();
 try {
  await db.exec('create role anon; create role authenticated; create role service_role');
  await db.exec(readFileSync('supabase/agent-knowledge-draft.sql','utf8'));
  const env={SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test',AGENT_HISTORY_ENCRYPTION_KEY:btoa(String.fromCharCode(...new Uint8Array(32).fill(42)))} as Env;
  let pages=0,offline=false;
  const fetcher:typeof fetch=async(url,init)=>{
   if(offline)throw Error('offline');
   const name=String(url).split('/').pop()!,b=JSON.parse(String(init?.body));
   const args:Record<string,unknown[]>={atlas_agent_knowledge_put:[b.p_namespace,b.p_owner,b.p_id,b.p_kind,b.p_ciphertext,b.p_version],atlas_agent_knowledge_page:[b.p_namespace,b.p_owner,b.p_kind,b.p_after,b.p_limit]};
   if(!args[name])throw Error('unexpected RPC');if(name.endsWith('_page'))pages++;
   return Response.json((await db.query<any>(`select public.${name}(${args[name].map((_,i)=>`$${i+1}`).join(',')}) v`,args[name])).rows[0].v);
  };
  const snapshot:KnowledgeSnapshotDraft={
   memory:[...Array.from({length:51},(_,i)=>({id:i+1,username:'alice',scope:'user' as const,content:`private-${i}`,created_at:'date'})),{id:52,username:'alice',scope:'org',content:'shared',created_at:'date'},{id:53,username:'bob',scope:'user',content:'other-private',created_at:'date'}],
   context:[{scope:'org',text:'context',updated_at:'date'}],guardrails:[{id:1,rule:'active',active:1,created_at:'date'},{id:2,rule:'inactive',active:0,created_at:'date'}],toolPrefs:[{tool:'stock',enabled:0,updated_at:'date'}],docs:[{id:1,name:'doc',content:'text',chars:4,created_at:'date'}],
  };
  const namespace='a'.repeat(32), plan=await planKnowledgeMigrationDraft(namespace,snapshot,{alice:'user:7',bob:'user:8'});
  for(const item of plan) await importKnowledgeDraft(env,item.scope,item.kind,item.id,item.value,fetcher);
  const result=await readAgentKnowledgeSupabaseDraft(env,`deployment:${namespace}`,'user:7',fetcher);
  expect(result.memory).toHaveLength(52);expect(result.memory[0]).toMatchObject({id:52,scope:'org'});expect(JSON.stringify(result)).not.toContain('other-private');
  expect(result.context).toBe('context');expect(result.guardrails.map(r=>r.rule)).toEqual(['active']);expect(result.toolPrefs.stock).toBe(0);expect(result.docs[0].name).toBe('doc');expect(pages).toBe(7);
  expect((await readAgentKnowledgeSupabaseDraft(env,`deployment:${namespace}`,'user:8',fetcher)).memory.map(r=>r.content)).toEqual(['other-private','shared']);
  const scope={namespace:`deployment:${namespace}`,owner:'org'};
  await importKnowledgeDraft(env,scope,'tool_pref','f'.repeat(32),JSON.stringify({tool:'stock',enabled:1,updated_at:'date'}),fetcher);
  await expect(readAgentKnowledgeSupabaseDraft(env,scope.namespace,'user:7',fetcher)).rejects.toThrow();
  await expect(readAgentKnowledgeSupabaseDraft(env,scope.namespace,'../other',fetcher)).rejects.toThrow();
  offline=true;await expect(readAgentKnowledgeSupabaseDraft(env,scope.namespace,'user:7',fetcher)).rejects.toThrow();
 } finally {await db.close();}
});
