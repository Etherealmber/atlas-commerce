import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import type { Env } from '../env';
import { importKnowledgeDraft, deleteKnowledgeDraft } from '../lib/agentKnowledgeSupabaseDraft';
import { verifyKnowledgeMigrationDraft } from '../lib/agentKnowledgeVerifyDraft';
import type { KnowledgeMigrationItemDraft } from '../lib/agentKnowledgeMigrationDraft';

it('compares all paginated encrypted records, including empty domains, and rejects differences', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role');
    await db.exec(readFileSync('supabase/agent-knowledge-draft.sql', 'utf8'));
    const env = { SUPABASE_JOURNAL_URL:'https://test.supabase.co', SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test', AGENT_HISTORY_ENCRYPTION_KEY:btoa(String.fromCharCode(...new Uint8Array(32).fill(42))) } as Env;
    let pages = 0; let offline = false;
    const fetcher: typeof fetch = async (url, init) => {
      if (offline) throw Error('offline');
      const name = String(url).split('/').pop()!, b = JSON.parse(String(init?.body));
      const mapping: Record<string, unknown[]> = {
        atlas_agent_knowledge_put:[b.p_namespace,b.p_owner,b.p_id,b.p_kind,b.p_ciphertext,b.p_version],
        atlas_agent_knowledge_page:[b.p_namespace,b.p_owner,b.p_kind,b.p_after,b.p_limit],
        atlas_agent_knowledge_delete:[b.p_namespace,b.p_owner,b.p_id,b.p_kind,b.p_version],
      };
      const args = mapping[name]; if (!args) throw Error('unexpected RPC');
      if (name.endsWith('_page')) pages++;
      const result = (await db.query<any>(`select public.${name}(${args.map((_,i)=>`$${i+1}`).join(',')}) v`,args)).rows[0].v;
      return Response.json(result);
    };
    const scope = {namespace:'deployment:1',owner:'org'};
    const domains = [{scope,kind:'doc' as const},{scope,kind:'guardrail' as const}];
    const expected: KnowledgeMigrationItemDraft[] = Array.from({length:51},(_,i)=>({scope,kind:'doc',id:(i+1).toString(16).padStart(32,'0'),value:`private-${i}`}));
    for (const item of expected) await importKnowledgeDraft(env,item.scope,item.kind,item.id,item.value,fetcher);
    expect(await verifyKnowledgeMigrationDraft(env,domains,expected,fetcher)).toEqual({domains:2,items:51});
    expect(pages).toBe(3);
    await expect(verifyKnowledgeMigrationDraft(env,domains,expected.slice(1),fetcher)).rejects.toThrow('verification failed');
    await expect(verifyKnowledgeMigrationDraft(env,domains,[...expected,{...expected[0]}],fetcher)).rejects.toThrow('verification failed');
    await expect(verifyKnowledgeMigrationDraft(env,[],expected,fetcher)).rejects.toThrow('verification failed');
    await expect(verifyKnowledgeMigrationDraft(env,[{scope:{namespace:undefined,owner:'org'},kind:'doc'}] as any,[],fetcher)).rejects.toThrow('verification failed');
    await expect(verifyKnowledgeMigrationDraft(env,[domains[0],domains[0]],[],fetcher)).rejects.toThrow('verification failed');
    const wrong = expected.map((x,i)=>i ? x : {...x,value:'wrong'});
    await expect(verifyKnowledgeMigrationDraft(env,domains,wrong,fetcher)).rejects.toThrow('verification failed');
    await deleteKnowledgeDraft(env,scope,'doc',expected[0].id,'1',fetcher);
    await expect(verifyKnowledgeMigrationDraft(env,domains,expected,fetcher)).rejects.toThrow('verification failed');
    offline = true;
    await expect(verifyKnowledgeMigrationDraft(env,domains,expected,fetcher)).rejects.toThrow();
  } finally { await db.close(); }
});
