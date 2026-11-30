import { expect, it, vi, afterEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { deleteMemory, loadAgentKnowledge } from '../lib/agent-knowledge';
import { registerAssistRoutes } from '../routes/assist';

afterEach(()=>vi.unstubAllGlobals());
function setup() {
  const sqlite = new DatabaseSync(':memory:');
  const db:any={prepare(sql:string){let params:any[]=[];return {bind(...a:any[]){params=a;return this;},async first(){return sqlite.prepare(sql).get(...params)||null;},async all(){return {success:true,results:sqlite.prepare(sql).all(...params)};},async run(){const result=sqlite.prepare(sql).run(...params);return {success:true,meta:{changes:Number(result.changes)}};}};},async batch(statements:any[]){return Promise.all(statements.map(s=>s.run()));}};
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
  const db:any={prepare:(sql:string)=>({bind(){return this;},async run(){return {success:true};},async first(){return sql.includes('FROM agent_controls')?{blocked:0,daily_tokens:0,weekly_tokens:0}:null;},async all(){return {success:true,results:[]};}}),async batch(){throw Error('offline');}};
  const app=new Hono<any>();registerAssistRoutes(app,{sessionUserFromHeader:()=>({username:'admin',role:'owner'}),authFailReason:async()=> 'ok',clientIp:()=> 'test',writeAudit:async()=>{}} as any);
  const env={DB:db,GROQ_API_KEY:'test'};const request=(path:string)=>app.request(path,{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({message:'hello'})},env);
  const buffered=await request('/api/assist/chat');expect(buffered.status).toBe(503);expect(await buffered.json()).toMatchObject({code:'AGENT_KNOWLEDGE_UNAVAILABLE'});
  const stream=await (await request('/api/assist/chat/stream')).text();expect(stream).toContain('AGENT_KNOWLEDGE_UNAVAILABLE');expect(stream).not.toContain('event: done');expect(stream).not.toContain('event: token');
  expect(fetcher).not.toHaveBeenCalled();
});
it('applies active guardrails to buffered special tasks and refuses them if knowledge fails',async()=>{
  const fetcher=vi.fn(async (_url:any,init:any)=>{
    const body=JSON.parse(init.body);
    const content=body.messages[0].content as string;
    expect(content).toContain('follow safety rule');expect(content).not.toContain('private memory');
    const reply=content.startsWith('Translate') ? JSON.stringify({fr:'Pièce',en:'Piece',ar:'قطعة'}) : 'Description correcte.';
    return Response.json({model:'test',choices:[{message:{content:reply}}]});
  });vi.stubGlobal('fetch',fetcher);
  let broken=false;
  const db:any={batch:async()=>{if(broken) throw Error('offline');return [];},prepare:(sql:string)=>({bind(){return this;},async run(){return {success:true};},async first(){return sql.includes('FROM agent_controls')?{blocked:0,daily_tokens:0,weekly_tokens:0}:null;},async all(){return {success:true,results:sql.includes('FROM agent_guardrails')?[{id:1,rule:'follow safety rule',active:1,created_at:'now'}]:sql.includes('FROM agent_memory')?[{id:1,username:'admin',scope:'user',content:'private memory',created_at:'now'}]:[]};}})};
  const app=new Hono<any>();registerAssistRoutes(app,{sessionUserFromHeader:()=>({username:'admin',role:'owner'}),authFailReason:async()=> 'ok',clientIp:()=> 'test',writeAudit:async()=>{}} as any);
  const env={DB:db,GROQ_API_KEY:'test'};const request=(body:any)=>app.request('/api/assist/chat',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify(body)},env);
  const description={task:'description',message:'product',product:{name:'test product'}};
  const translation={task:'catalog_translation',message:JSON.stringify({name:'Piece',kind:'unit',language:'en'})};
  expect((await request(description)).status).toBe(200);expect((await request(translation)).status).toBe(200);expect(fetcher).toHaveBeenCalledTimes(2);
  // Fail an actual read after the schema has initialized.
  broken=true;const old=db.prepare;db.prepare=(sql:string)=>sql.includes('FROM agent_guardrails')?(()=>{throw Error('offline');})():old(sql);
  for(const body of [description,translation]){const res=await request(body);expect(res.status).toBe(503);expect(await res.json()).toMatchObject({code:'AGENT_KNOWLEDGE_UNAVAILABLE'});}
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('enforces memory ownership in the deletion statement',async()=>{
  const {sqlite,db}=setup();
  try {
    await loadAgentKnowledge(db,'alice');
    sqlite.exec("insert into agent_memory(username,scope,content) values('alice','user','private'),('alice','org','shared'),('bob','user','other')");
    expect(await deleteMemory(db,1,'bob',false)).toBe(false);
    expect(await deleteMemory(db,2,'alice',false)).toBe(false);
    expect(await deleteMemory(db,3,'alice',false)).toBe(false);
    expect(await deleteMemory(db,1,'alice',false)).toBe(true);
    expect(await deleteMemory(db,2,'admin',true)).toBe(true);
    expect(await deleteMemory(db,999,'admin',true)).toBe(false);
    expect((sqlite.prepare('select count(*) n from agent_memory').get() as any).n).toBe(1);
  } finally {sqlite.close();}
});
it('rejects malformed tool policy instead of accidentally enabling a tool',async()=>{
  const {sqlite,db}=setup();
  try {
    await loadAgentKnowledge(db,'alice');
    sqlite.exec("insert into agent_tool_prefs(tool,enabled) values('stock',2)");
    await expect(loadAgentKnowledge(db,'alice')).rejects.toThrow('tool preferences unavailable');
    sqlite.exec("update agent_tool_prefs set enabled=0; insert into agent_tool_prefs(tool,enabled) values('__proto__',0)");
    const knowledge=await loadAgentKnowledge(db,'alice');
    expect(knowledge.toolPrefs.stock).toBe(0);expect(knowledge.toolPrefs['__proto__']).toBe(0);
  } finally {sqlite.close();}
});
it('validates production policy switches and prevents caching personal knowledge',async()=>{
  const {sqlite,db}=setup();
  try {
    await loadAgentKnowledge(db,'alice');
    sqlite.exec("insert into agent_guardrails(id,rule,active) values(1,'rule',0)");
    const app=new Hono<any>();
    registerAssistRoutes(app,{sessionUserFromHeader:()=>({username:'alice',role:'admin'}),authFailReason:async()=> 'ok',clientIp:()=> 'test',requireOwnerOrAdmin:async()=>({ok:true})} as any);
    const env={DB:db};
    const request=(path:string,body:unknown)=>app.request(path,{method:'PUT',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify(body)},env);
    for(const active of ['false',0,null,undefined]) {
      const res=await request('/api/agent/knowledge/guardrails/1',{active});expect(res.status).toBe(400);
    }
    expect((sqlite.prepare('select active from agent_guardrails where id=1').get() as any).active).toBe(0);
    expect((await request('/api/agent/knowledge/guardrails/1',{active:true})).status).toBe(200);
    const knowledge=await app.request('/api/agent/knowledge',{headers:{Authorization:'Bearer test'}},env);
    expect(knowledge.headers.get('Cache-Control')).toBe('no-store');
    const json:any=await knowledge.json();const tool=json.data.tools[0].name;
    expect((await request('/api/agent/knowledge/tools',{tool,enabled:false})).status).toBe(200);
    for(const enabled of ['false',1,null,undefined]) expect((await request('/api/agent/knowledge/tools',{tool,enabled})).status).toBe(400);
    expect((sqlite.prepare('select enabled from agent_tool_prefs where tool=?').get(tool) as any).enabled).toBe(0);
  } finally {sqlite.close();}
});
