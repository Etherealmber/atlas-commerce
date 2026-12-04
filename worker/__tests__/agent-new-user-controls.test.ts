import { expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { agentAccessVerdict, agentQuotaAdd, getAgentControlRow } from '../routes/assist';

it('initializes a new user safely under concurrent first requests and respects a concurrent block',async()=>{
 const sqlite=new DatabaseSync(':memory:');
 try {
  let initialReads=0,release!:()=>void;
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  const db:any={prepare(sql:string){let values:any[]=[];return {bind(...v:any[]){values=v;return this;},async run(){const result=sqlite.prepare(sql).run(...values);return {success:true,meta:{changes:Number(result.changes)}};},async first(){const result=sqlite.prepare(sql).get(...values)||null;if(sql.startsWith('SELECT * FROM agent_controls') && !result && initialReads<2){if(++initialReads===2) release();await barrier;}return result;}};}};
  const [a,b]=await Promise.all([getAgentControlRow(db,'new-user'),getAgentControlRow(db,'new-user')]);
  expect(a).toMatchObject({username:'new-user',daily_tokens:0,weekly_tokens:0});expect(b).toMatchObject({username:'new-user',daily_tokens:0,weekly_tokens:0});
  expect((sqlite.prepare('select count(*) n from agent_controls').get() as any).n).toBe(1);
  // Another request wins creation and blocks the user before our insert.
  let inserted=false;
  const racing:any={prepare(sql:string){const stmt=db.prepare(sql);if(!sql.startsWith('INSERT OR IGNORE')) return stmt;let args:any[]=[];return {bind(...v:any[]){args=v;return this;},async run(){if(!inserted){inserted=true;sqlite.prepare('insert into agent_controls(username,blocked,daily_tokens,daily_date,weekly_tokens,weekly_start) values(?,1,0,?,0,?)').run(...args);}return stmt.bind(...args).run();}};}};
  // Do not wait on the two-request barrier again.
  initialReads=2;
  expect((await agentAccessVerdict({} as any,racing,'blocked-user','user'))).toMatchObject({ok:false,status:403,payload:{code:'AGENT_BLOCKED'}});
  sqlite.prepare('update agent_controls set daily_tokens=40000,weekly_tokens=0 where username=?').run('new-user');
  expect(await agentAccessVerdict({} as any,db,'new-user','user')).toMatchObject({ok:false,status:429});
  expect(await agentAccessVerdict({} as any,db,'new-user','admin')).toEqual({ok:true});
  expect(await agentAccessVerdict({} as any,db,'new-user','owner')).toEqual({ok:true});
 } finally {sqlite.close();}
});

it('atomically accumulates D1 fallback charges and avoids stale rollover overwrites',async()=>{
 const sqlite=new DatabaseSync(':memory:');
 try {
  const db:any={prepare(sql:string){let values:any[]=[];return {bind(...v:any[]){values=v;return this;},async run(){const result=sqlite.prepare(sql).run(...values);return {success:true,meta:{changes:Number(result.changes)}};},async first(){return sqlite.prepare(sql).get(...values)||null;}};}};
  await getAgentControlRow(db,'alice');
  await Promise.all(Array.from({length:25},()=>agentQuotaAdd({} as any,db,'alice',7)));
  expect(sqlite.prepare('select daily_tokens,weekly_tokens from agent_controls where username=?').get('alice')).toMatchObject({daily_tokens:175,weekly_tokens:175});
  sqlite.prepare("update agent_controls set daily_date='2000-01-01',daily_tokens=39000 where username='alice'").run();
  let raced=false;
  const racing:any={prepare(sql:string){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE agent_controls SET\n      daily_tokens = CASE WHEN daily_date <>'))return stmt;let args:any[]=[];return {bind(...v:any[]){args=v;return this;},async run(){if(!raced){raced=true;sqlite.exec("update agent_controls set daily_date=date('now'),daily_tokens=123,weekly_tokens=456 where username='alice'");}return stmt.bind(...args).run();}};}};
  expect(await getAgentControlRow(racing,'alice')).toMatchObject({daily_tokens:123,weekly_tokens:456});
  await expect(agentQuotaAdd({} as any,db,'alice',-1)).rejects.toThrow();
 } finally {sqlite.close();}
});
