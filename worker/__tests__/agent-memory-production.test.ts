import { agentHistoryFixture } from './helpers/agentHistoryFixture';
import { putAgentDraft } from '../lib/agentSupabaseDraft';
import { it, expect, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { registerAssistRoutes } from '../routes/assist';
import { addSupabaseAgentDocument, readSupabaseAgentDocuments } from '../lib/agentKnowledgeProduction';
import { loadAgentKnowledge } from '../lib/agent-knowledge';

it('uses fresh encrypted Supabase memory in production routes without importing D1 memory',async()=>{
 const pg=new PGlite(), sqlite=new DatabaseSync(':memory:');
 try {
  await pg.exec('create role anon; create role authenticated; create role service_role');
  await pg.exec(readFileSync('supabase/agent-knowledge-install.sql','utf8'));
  sqlite.exec("create table app_config(key text primary key, value text, updated_at text);create table app_users(id integer primary key, username text, role text, active integer);insert into app_users values(1,'alice','admin',1),(2,'bob','user',1)");
  let denyLegacy=false;
  const d1:any={prepare(sql:string){if(denyLegacy && /agent_(memory|context|guardrails|tool_prefs|docs)/.test(sql)) throw Error('legacy knowledge access');let args:any[]=[];return {bind(...v:any[]){args=v;return this;},async run(){const r=sqlite.prepare(sql).run(...args);return {success:true,meta:{changes:Number(r.changes)}};},async first(){return sqlite.prepare(sql).get(...args)||null;},async all(){return {success:true,results:sqlite.prepare(sql).all(...args)};}};},async batch(stmts:any[]){return Promise.all(stmts.map(s=>s.run()));}};
  let offline=false;const providerBodies:any[]=[];
  const historyRpc = agentHistoryFixture();
  vi.stubGlobal('fetch',async(url:unknown,init:any)=>{
   if(offline) throw Error('offline');
   const b=JSON.parse(init.body);
   if(String(url).startsWith('https://api.groq.com/')) { providerBodies.push(b);const usage={prompt_tokens:10,completion_tokens:5};if(b.stream)return new Response('data: '+JSON.stringify({model:'test-model',choices:[{delta:{content:'ok'},finish_reason:'stop'}],usage})+'\n\ndata: [DONE]\n\n');return Response.json({model:'test-model',usage,choices:[{message:{content:'ok'}}]}); }
   const name=String(url).split('/').pop()!;
   const history = historyRpc(name, b); if (history) return history;
   const args:Record<string,unknown[]>={atlas_agent_knowledge_put:[b.p_namespace,b.p_owner,b.p_id,b.p_kind,b.p_ciphertext,b.p_version],atlas_agent_knowledge_get:[b.p_namespace,b.p_owner,b.p_kind,b.p_id],atlas_agent_knowledge_page:[b.p_namespace,b.p_owner,b.p_kind,b.p_after,b.p_limit],atlas_agent_knowledge_delete:[b.p_namespace,b.p_owner,b.p_id,b.p_kind,b.p_version]};
   if(!args[name]) throw Error('unexpected RPC');
   return Response.json((await pg.query<any>(`select public.${name}(${args[name].map((_,i)=>`$${i+1}`).join(',')}) v`,args[name])).rows[0].v);
  });
  let session={username:'alice',role:'admin'};
  const app=new Hono<any>();registerAssistRoutes(app,{authFailReason:async()=> 'ok',sessionUserFromHeader:()=>session,clientIp:()=> 'test',requireOwnerOrAdmin:async(c:any)=>session.role==='admin'?{ok:true}:{ok:false,response:c.json({success:false},403)},writeAudit:async()=>{}} as any);
  const env:any={ENVIRONMENT:'production',AGENT_HISTORY_STORAGE:'supabase',AGENT_MEMORY_STORAGE:'supabase',AGENT_SHARED_CONFIG_STORAGE:'supabase',AGENT_DOCUMENTS_STORAGE:'supabase',GROQ_API_KEY:'test',AGENT_QUOTA_NAMESPACE:'a'.repeat(32),SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test',AGENT_HISTORY_ENCRYPTION_KEY:btoa(String.fromCharCode(...new Uint8Array(32).fill(42))),DB:d1};
  await putAgentDraft(env, 'alice', 'test-thread', JSON.stringify({title:'Test',messages:[]}), null, {title:'Test',message_count:0});
  await putAgentDraft(env, 'admin', 'test-thread', JSON.stringify({title:'Test',messages:[]}), null, {title:'Test',message_count:0});
  const req=(path:string,method='GET',body?:any)=>app.request(path,{method,headers:{Authorization:'Bearer test','Content-Type':'application/json'},...(body?{body:JSON.stringify(path.startsWith('/api/assist/chat') ? {thread_id:'test-thread',...body} : body)}:{})},env);
  // Seed legacy tables, then assert the selected production path never touches them.
  await loadAgentKnowledge(d1,'alice');denyLegacy=true;
  expect((await req('/api/agent/knowledge')).status).toBe(200);
  sqlite.exec("insert into agent_memory(username,scope,content) values('alice','user','legacy')");
  sqlite.exec("insert into agent_context(scope,text) values('org','legacy context'); insert into agent_tool_prefs(tool,enabled) values('get_dashboard_snapshot',1); insert into agent_guardrails(rule,active) values('old rule',1); insert into agent_docs(name,content,chars) values('old doc','legacy',6)");
  expect((await req('/api/agent/knowledge/context','PUT',{text:'new context'})).status).toBe(200);
  expect((await req('/api/agent/knowledge/tools','PUT',{tool:'get_dashboard_snapshot',enabled:false})).status).toBe(200);
  const rule:any=await (await req('/api/agent/knowledge/guardrails','POST',{rule:'new rule'})).json();
  const doc:any=await (await req('/api/agent/knowledge/docs','POST',{name:'guide',content:'unique content explains inventory handling' })).json();
  expect(rule.success).toBe(true);expect(doc.success).toBe(true);
  const personal:any=await (await req('/api/agent/knowledge/memory','POST',{content:'secret',scope:'user'})).json();
  const shared:any=await (await req('/api/agent/knowledge/memory','POST',{content:'shared',scope:'org'})).json();
  expect(personal.success).toBe(true);expect(shared.success).toBe(true);
  const alice:any=await (await req('/api/agent/knowledge')).json();
  expect(alice.data.memory.map((m:any)=>m.content).sort()).toEqual(['secret','shared']);
  expect(alice.data.guardrails.map((r:any)=>r.rule)).toEqual(['new rule']);expect(alice.data.docs.map((d:any)=>d.name)).toEqual(['guide']);
  expect(alice.data.context).toBe('new context');expect(alice.data.tools.find((t:any)=>t.name==='get_dashboard_snapshot').enabled).toBe(false);
  expect(JSON.stringify((await pg.query('select ciphertext from public.atlas_agent_knowledge_items')).rows)).not.toContain('secret');
  expect((await req('/api/assist/chat','POST',{message:'unique content'})).status).toBe(200);
  expect(await (await req('/api/assist/chat/stream','POST',{message:'unique content'})).text()).toContain('event: done');
  expect(providerBodies).toHaveLength(2);
  for(const body of providerBodies) { const prompt=body.messages[0].content;expect(prompt).toContain('new rule');expect(prompt).toContain('new context');expect(prompt).toContain('secret');expect(prompt).toContain('unique content explains inventory handling');expect(body.tools.some((t:any)=>t.function.name==='get_dashboard_snapshot')).toBe(false); }
  session={username:'bob',role:'user'};
  const bob:any=await (await req('/api/agent/knowledge')).json();expect(bob.data.memory.map((m:any)=>m.content)).toEqual(['shared']);expect(bob.data.context).toBe('new context');
  expect((await req('/api/agent/knowledge/context','PUT',{text:'unauthorized'})).status).toBe(403);
  expect((await req(`/api/agent/knowledge/guardrails/${rule.data.id}`,'DELETE')).status).toBe(403);
  expect((await req(`/api/agent/knowledge/docs/${doc.data.id}`,'DELETE')).status).toBe(403);
  expect((await req('/api/agent/knowledge/tools','PUT',{tool:'get_dashboard_snapshot',enabled:true})).status).toBe(403);
  expect((await req(`/api/agent/knowledge/memory/${personal.data.id}`,'DELETE')).status).toBe(404);
  expect((await req(`/api/agent/knowledge/memory/${shared.data.id}`,'DELETE')).status).toBe(404);
  session={username:'alice',role:'admin'};
  expect((await req(`/api/agent/knowledge/memory/${shared.data.id}`,'DELETE')).status).toBe(200);
  expect((await req(`/api/agent/knowledge/guardrails/${rule.data.id}`,'PUT',{active:false})).status).toBe(200);
  expect((await (await req('/api/agent/knowledge')).json() as any).data.guardrails[0].active).toBe(0);
  expect((await req(`/api/agent/knowledge/guardrails/${rule.data.id}`,'DELETE')).status).toBe(200);
  expect((await req(`/api/agent/knowledge/docs/${doc.data.id}`,'DELETE')).status).toBe(200);
  expect((sqlite.prepare('select rule from agent_guardrails').get() as any).rule).toBe('old rule');
  expect((sqlite.prepare('select content from agent_memory').get() as any).content).toBe('legacy');
  for(let i=0;i<41;i++) await addSupabaseAgentDocument(env,session,'guardrail',{rule:`policy ${i}`});
  await expect(readSupabaseAgentDocuments(env,session,false)).rejects.toThrow();
  expect((await readSupabaseAgentDocuments(env,session,true)).guardrails).toHaveLength(41);
  expect((await req('/api/assist/chat','POST',{message:'hello'})).status).toBe(503);expect(providerBodies).toHaveLength(2);
  offline=true;
  expect((await req('/api/agent/knowledge')).status).toBe(503);
  expect((await req('/api/agent/knowledge/memory','POST',{content:'x'})).status).toBe(503);
 } finally {vi.unstubAllGlobals();sqlite.close();await pg.close();}
});

it('selects fresh Supabase knowledge only in the production configuration',async()=>{
 const ts=await import('typescript');
 const config=ts.parseConfigFileTextToJson('wrangler.jsonc',readFileSync('wrangler.jsonc','utf8'));
 expect(config.error).toBeUndefined();
 expect(config.config.vars).toMatchObject({ENVIRONMENT:'production',AGENT_MEMORY_STORAGE:'supabase',AGENT_SHARED_CONFIG_STORAGE:'supabase',AGENT_DOCUMENTS_STORAGE:'supabase'});
 expect(config.config.vars.AGENT_QUOTA_NAMESPACE).toMatch(/^[a-f0-9]{32}$/);
 expect(config.config.vars.AGENT_QUOTA_PREVIEW).not.toBe('1');
});
