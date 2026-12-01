import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { deleteKnowledgeDraft, pageKnowledgeDraft, putKnowledgeDraft } from '../lib/agentKnowledgeSupabaseDraft';
import { AgentStorageConflict, AgentStorageUnavailable } from '../lib/agentSupabaseDraft';
import type { Env } from '../env';

it('encrypts knowledge with scope-bound associated data and uses CAS over real SQL', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role');
    await db.exec(readFileSync('supabase/agent-knowledge-draft.sql','utf8'));
    const env = { SUPABASE_JOURNAL_URL:'https://test.supabase.co', SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test', AGENT_HISTORY_ENCRYPTION_KEY:btoa(String.fromCharCode(...new Uint8Array(32).fill(42))) } as Env;
    const fetcher: typeof fetch = async (url,init) => {
      const name=String(url).split('/').pop(); const b=JSON.parse(String(init?.body));
      const args=name==='atlas_agent_knowledge_put' ? [b.p_namespace,b.p_owner,b.p_id,b.p_kind,b.p_ciphertext,b.p_version] : name==='atlas_agent_knowledge_page' ? [b.p_namespace,b.p_owner,b.p_kind,b.p_after,b.p_limit] : [b.p_namespace,b.p_owner,b.p_id,b.p_kind,b.p_version];
      const result=await db.query<any>(`select public.${name}(${args.map((_,i)=>`$${i+1}`).join(',')}) v`,args);
      return Response.json(result.rows[0].v);
    };
    const scope={namespace:'deployment:1',owner:'user:7'}, id='a'.repeat(32);
    const version=await putKnowledgeDraft(env,scope,'memory',id,'private memory',null,fetcher);
    const raw=(await db.query<any>('select ciphertext from public.atlas_agent_knowledge_items')).rows[0].ciphertext;
    expect(raw).not.toContain('private memory');
    expect(await pageKnowledgeDraft(env,scope,'memory',null,fetcher)).toEqual([{id,version,value:'private memory'}]);
    expect(await pageKnowledgeDraft(env,{...scope,owner:'user:8'},'memory',null,fetcher)).toEqual([]);
    await expect(putKnowledgeDraft(env,scope,'memory',id,'stale','2',fetcher)).rejects.toBeInstanceOf(AgentStorageConflict);
    await deleteKnowledgeDraft(env,scope,'memory',id,version,fetcher);
    expect(await pageKnowledgeDraft(env,scope,'memory',null,fetcher)).toEqual([]);
    await expect(putKnowledgeDraft(env,scope,'memory',id,'revive',null,fetcher)).rejects.toBeInstanceOf(AgentStorageConflict);
  } finally { await db.close(); }
});


it('rejects duplicate, backward, and malformed pages rather than skipping knowledge', async () => {
  const env = {SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test',AGENT_HISTORY_ENCRYPTION_KEY:btoa(String.fromCharCode(...new Uint8Array(32).fill(42)))} as Env;
  const scope={namespace:'deployment:1',owner:'user:7'};
  const row=(id:string)=>({id,version:'1',ciphertext:'x'});
  for (const [after,rows] of [
    [null,[row('b'.repeat(32)),row('b'.repeat(32))]],
    [null,[row('b'.repeat(32)),row('a'.repeat(32))]],
    ['b'.repeat(32),[row('a'.repeat(32))]],
    [null,[row('invalid')]],
  ] as [string | null, any[]][]) {
    await expect(pageKnowledgeDraft(env,scope,'memory',after,async()=>Response.json(rows))).rejects.toBeInstanceOf(AgentStorageUnavailable);
  }
});
