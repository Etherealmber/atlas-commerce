import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import type { Env } from '../env';
import { planKnowledgeMigrationDraft } from '../lib/agentKnowledgeMigrationDraft';
import { deleteKnowledgeDraft, getKnowledgeDraft, importKnowledgeDraft } from '../lib/agentKnowledgeSupabaseDraft';
import { AgentStorageConflict, AgentStorageUnavailable } from '../lib/agentSupabaseDraft';

it('reconciles an ambiguous encrypted create without overwriting or resurrecting knowledge', async () => {
  const db=new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role');
    await db.exec(readFileSync('supabase/agent-knowledge-draft.sql','utf8'));
    const env={SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test',AGENT_HISTORY_ENCRYPTION_KEY:btoa(String.fromCharCode(...new Uint8Array(32).fill(42)))} as Env;
    const scope={namespace:'deployment:1',owner:'user:7'}, other={...scope,owner:'user:8'}, id='a'.repeat(32);
    let lost=false; let offline=false;
    const fetcher:typeof fetch=async (url,init)=>{
      const name=String(url).split('/').pop()!,b=JSON.parse(String(init?.body));
      if(offline) throw Error('offline');
      const mapping:Record<string,any[]>={atlas_agent_knowledge_put:[b.p_namespace,b.p_owner,b.p_id,b.p_kind,b.p_ciphertext,b.p_version],atlas_agent_knowledge_get:[b.p_namespace,b.p_owner,b.p_kind,b.p_id],atlas_agent_knowledge_delete:[b.p_namespace,b.p_owner,b.p_id,b.p_kind,b.p_version]};
      const args=mapping[name];if(!args) throw Error('unexpected RPC');
      const result=(await db.query<any>(`select public.${name}(${args.map((_,i)=>`$${i+1}`).join(',')}) v`,args)).rows[0].v;
      if(name==='atlas_agent_knowledge_put' && !lost){lost=true;throw Error('response lost after commit');}
      return Response.json(result);
    };
    expect(await importKnowledgeDraft(env,scope,'memory',id,'important memory',fetcher)).toBe('1');
    expect(await getKnowledgeDraft(env,scope,'memory',id,fetcher)).toEqual({id,version:'1',value:'important memory'});
    expect(await getKnowledgeDraft(env,other,'memory',id,fetcher)).toBeNull();
    expect(await importKnowledgeDraft(env,scope,'memory',id,'important memory',fetcher)).toBe('1');
    await expect(importKnowledgeDraft(env,scope,'memory',id,'different data',fetcher)).rejects.toBeInstanceOf(AgentStorageConflict);
    await deleteKnowledgeDraft(env,scope,'memory',id,'1',fetcher);
    await expect(importKnowledgeDraft(env,scope,'memory',id,'important memory',fetcher)).rejects.toBeInstanceOf(AgentStorageConflict);
    expect(await getKnowledgeDraft(env,scope,'memory',id,fetcher)).toBeNull();
    const snapshot={memory:[{id:12,username:'alice',scope:'user' as const,content:'private',created_at:'2026-01-01'}],context:[{scope:'org',text:'context',updated_at:'2026-01-01'}],guardrails:[{id:15,rule:'rule',active:1,created_at:'2026-01-01'}],toolPrefs:[{tool:'stock',enabled:0,updated_at:'2026-01-01'}],docs:[{id:14,name:'guide',content:'text',chars:4,created_at:'2026-01-01'}]};
    const plan=await planKnowledgeMigrationDraft('b'.repeat(32),snapshot,{alice:'user:7'});
    for (const item of plan) {
      expect(await importKnowledgeDraft(env,item.scope,item.kind,item.id,item.value,fetcher)).toBe('1');
      expect((await getKnowledgeDraft(env,item.scope,item.kind,item.id,fetcher))?.value).toBe(item.value);
      expect(await importKnowledgeDraft(env,item.scope,item.kind,item.id,item.value,fetcher)).toBe('1');
    }
    const raw=await db.query<any>("select ciphertext from public.atlas_agent_knowledge_items where namespace=$1",['deployment:'+'b'.repeat(32)]);
    expect(raw.rows).toHaveLength(5);expect(JSON.stringify(raw.rows)).not.toContain('private');expect(JSON.stringify(raw.rows)).not.toContain('guide');
    offline=true;await expect(importKnowledgeDraft(env,scope,'memory','b'.repeat(32),'data',fetcher)).rejects.toBeInstanceOf(AgentStorageUnavailable);
    const grants=(await db.query<any>("select has_function_privilege('authenticated','public.atlas_agent_knowledge_get(text,text,text,text)','execute') client,has_function_privilege('service_role','public.atlas_agent_knowledge_get(text,text,text,text)','execute') service")).rows[0];
    expect(grants).toEqual({client:false,service:true});
  } finally { await db.close(); }
});
