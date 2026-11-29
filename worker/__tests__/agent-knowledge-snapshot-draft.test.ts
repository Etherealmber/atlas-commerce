import { expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readKnowledgeSnapshotDraft, readStableKnowledgeSnapshotDraft } from '../lib/agentKnowledgeSnapshotDraft';
import { planKnowledgeMigrationDraft } from '../lib/agentKnowledgeMigrationDraft';

function setup() {
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec(`create table agent_memory (id integer primary key,username text,scope text,content text,created_at text);
 create table agent_context(scope text primary key,text text,updated_at text);
 create table agent_guardrails(id integer primary key,rule text,active integer,created_at text);
 create table agent_tool_prefs(tool text primary key,enabled integer,updated_at text);
 create table agent_docs(id integer primary key,name text,content text,chars integer,created_at text);`);
 const db={prepare(sql:string){let params:any[]=[]; return {bind(...args:any[]){params=args;return this;},async first(){return sqlite.prepare(sql).get(...params) || null;},async all(){return {success:true,results:sqlite.prepare(sql).all(...params)};}};}} as unknown as D1Database;
 return {sqlite,db};
}
it('reads every page from all knowledge tables without modifying the source',async()=>{
 const {sqlite,db}=setup();
 try {
  const insert=sqlite.prepare('insert into agent_memory values(?,?,?,?,?)');
  for(let n=1;n<=205;n++)insert.run(n,'alice',n===1?'org':'user',`memory-${n}`,'2026-01-01');
  sqlite.exec("insert into agent_context values('org','context','2026-01-01');insert into agent_guardrails values(4,'rule',0,'2026-01-01');insert into agent_tool_prefs values('stock',0,'2026-01-01');insert into agent_docs values(7,'doc','text',4,'2026-01-01');");
  const snap=await readKnowledgeSnapshotDraft(db); expect(snap.memory).toHaveLength(205);expect(snap.memory[204].content).toBe('memory-205');
  const plan=await planKnowledgeMigrationDraft('a'.repeat(32),snap,{alice:'user:1'});expect(plan).toHaveLength(209);
  expect((sqlite.prepare('select count(*) n from agent_memory').get() as any).n).toBe(205);
 } finally { sqlite.close(); }
});
it('rejects missing tables, unpageable keys and count-changing source writes',async()=>{
 const {sqlite,db}=setup();
 try {
  sqlite.exec("insert into agent_tool_prefs values('',1,'now')");
  await expect(readKnowledgeSnapshotDraft(db)).rejects.toThrow('unavailable or changed');
  sqlite.exec('delete from agent_tool_prefs; drop table agent_docs');
  await expect(readKnowledgeSnapshotDraft(db)).rejects.toThrow();
 } finally {sqlite.close();}
 const x=setup();
 try {
  let calls=0;const original=x.db.prepare.bind(x.db);
  const altered={prepare(sql:string){const stmt=original(sql);if(sql.startsWith('SELECT count(*) AS n FROM agent_memory')){return {...stmt,first:async()=>({n:++calls===1?0:1})};}return stmt;}} as unknown as D1Database;
  await expect(readKnowledgeSnapshotDraft(altered)).rejects.toThrow('unavailable or changed');
 } finally {x.sqlite.close();}
});

it('detects same-count edits between inventories without claiming a writer fence', async () => {
 const {sqlite,db}=setup();
 try {
  sqlite.exec("insert into agent_memory values(1,'alice','user','before','now')");
  const original=db.prepare.bind(db); let docsCounts=0;
  const changing={prepare(sql:string) {
   const stmt=original(sql);
   if(sql.startsWith('SELECT count(*) AS n FROM agent_docs')) {
    return {...stmt,first:async()=>{ const result=await stmt.first(); if(++docsCounts===2) sqlite.exec("update agent_memory set content='after' where id=1"); return result; }};
   }
   return stmt;
  }} as unknown as D1Database;
  await expect(readStableKnowledgeSnapshotDraft(changing)).rejects.toThrow('unavailable or changed');
  const stable=await readStableKnowledgeSnapshotDraft(db);
  expect(stable.memory[0].content).toBe('after');
 } finally {sqlite.close();}
});
