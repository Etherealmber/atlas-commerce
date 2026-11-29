import { expect, it, vi, afterEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { loadAgentKnowledge } from '../lib/agent-knowledge';
import { registerAssistRoutes } from '../routes/assist';

afterEach(()=>vi.unstubAllGlobals());
function setup() {
  const sqlite = new DatabaseSync(':memory:');
  const db:any={prepare(sql:string){let params:any[]=[];return {bind(...a:any[]){params=a;return this;},async first(){return sqlite.prepare(sql).get(...params)||null;},async all(){return {success:true,results:sqlite.prepare(sql).all(...params)};},async run(){sqlite.prepare(sql).run(...params);return {success:true,meta:{changes:1}};}};},async batch(statements:any[]){return Promise.all(statements.map(s=>s.run()));}};
  return {sqlite,db};
}
it('does not silently drop active guardrails behind inactive records or overflow', async()=>{
  const {sqlite,db}=setup();
  try {
    await loadAgentKnowledge(db,'alice');
    const insert=sqlite.prepare('INSERT INTO agent_guardrails (rule,active) VALUES(?,?)');
    for(let i=0;i<45;i++)insert.run('inactive',0);
    insert.run('important',1);
    expect((await loadAgentKnowledge(db,'alice')).guardrails.map(x=>x.rule)).toEqual(['important']);
    for(let i=0;i<40;i++)insert.run(`active-${i}`,1);
    await expect(loadAgentKnowledge(db,'alice')).rejects.toThrow('Too many active');
    const settings=await loadAgentKnowledge(db,'alice',{forAdminSettings:true});
    expect(settings.guardrails).toHaveLength(86);expect(settings.guardrails.filter(r=>r.active===1)).toHaveLength(41);expect(settings.guardrailsTruncated).toBe(false);
    sqlite.prepare('UPDATE agent_guardrails SET active=0 WHERE rule=?').run('important');
    expect((await loadAgentKnowledge(db,'alice')).guardrails).toHaveLength(40);
    for(let i=0;i<120;i++)insert.run('more inactive',0);
    const truncated=await loadAgentKnowledge(db,'alice',{forAdminSettings:true});expect(truncated.guardrails).toHaveLength(200);expect(truncated.guardrailsTruncated).toBe(true);expect(truncated.guardrails.filter(r=>r.active===1)).toHaveLength(40);
  } finally {sqlite.close();}
});
it('refuses buffered and streaming general chat before provider dispatch when knowledge is unavailable',async()=>{
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
  const db:any={prepare:()=>({bind(){return this;},async run(){return {success:true};},async first(){return null;},async all(){return {success:true,results:[]};}}),async batch(){throw Error('offline');}};
  const app=new Hono<any>();registerAssistRoutes(app,{sessionUserFromHeader:()=>({username:'admin',role:'owner'}),authFailReason:async()=> 'ok',clientIp:()=> 'test',writeAudit:async()=>{}} as any);
  const env={DB:db,GROQ_API_KEY:'test'};const request=(path:string)=>app.request(path,{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({message:'hello'})},env);
  const buffered=await request('/api/assist/chat');expect(buffered.status).toBe(503);expect(await buffered.json()).toMatchObject({code:'AGENT_KNOWLEDGE_UNAVAILABLE'});
  const stream=await (await request('/api/assist/chat/stream')).text();expect(stream).toContain('AGENT_KNOWLEDGE_UNAVAILABLE');expect(stream).not.toContain('event: done');expect(stream).not.toContain('event: token');
  expect(fetcher).not.toHaveBeenCalled();
});
