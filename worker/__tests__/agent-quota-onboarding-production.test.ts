import { expect,it,vi } from 'vitest';
import { Hono } from 'hono';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { registerUsersAdminRoutes } from '../routes/usersAdmin';

it('provisions new non-admin accounts before activation and recovers ambiguous failures',async()=>{
 const pg=new PGlite(),sqlite=new DatabaseSync(':memory:');
 try {
  await pg.exec('create role anon;create role authenticated;create role service_role');
  for(const file of ['agent-quota-reservations-draft.sql','agent-quota-cutover-draft.sql','agent-quota-provisioning-draft.sql']) await pg.exec(readFileSync(`supabase/${file}`,'utf8'));
  sqlite.exec("create table app_users(id integer primary key autoincrement,username text unique,password_hash text,password_salt text,role text,display_name text,created_by text,email text,active integer default 1)");
  sqlite.exec('create table app_config(key text primary key, value text)');
  let failBatch=false;
  const db:any={prepare(sql:string){let args:any[]=[];return {bind(...v:any[]){args=v;return this;},async run(){const r=sqlite.prepare(sql).run(...args);return {success:true,meta:{changes:Number(r.changes)}};},async first(){return sqlite.prepare(sql).get(...args)||null;}};},async batch(stmts:any[]){if(failBatch) throw Error('D1 unavailable');sqlite.exec('begin');try{const results=[];for(const s of stmts)results.push(await s.run());sqlite.exec('commit');return results;}catch(e){sqlite.exec('rollback');throw e;}}};
  let offline=false,lost=false,calls=0;
  vi.stubGlobal('fetch',async(_url:any,init:any)=>{calls++;if(offline)throw Error('offline');const value=(await pg.query<any>('select public.atlas_agent_quota_ensure_new($1) v',[JSON.parse(init.body).p_account])).rows[0].v;if(lost) throw Error('response lost');return Response.json(value);});
  let owner=true;const app=new Hono<any>();registerUsersAdminRoutes(app as any,{requireOwner:(c:any)=>owner?({ok:true,username:'owner'}):({ok:false,response:c.json({success:false},403)}),checkConfirmPassword:async()=>({ok:true}),getOwnerUsername:()=> 'owner',normalizePassword:(x:string)=>x,ensureSecurityTables:async()=>{},randomChallenge:()=> 'salt-salt-salt-salt',hashUserPassword:async()=> 'hash',writeAudit:async()=>{}} as any);
  const env:any={ENVIRONMENT:'production',AGENT_QUOTA_PROVISIONING:'supabase',AGENT_QUOTA_NAMESPACE:'a'.repeat(32),SUPABASE_JOURNAL_URL:'https://test.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test',DB:db};
  const req=(path:string,body:any,method='POST')=>app.request(path,{method,headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify(body)},env);
  expect((await req('/api/admin/users',{username:'alice',password:'123456',role:'user'})).status).toBe(200);
  const alice:any=sqlite.prepare('select id,active from app_users where username=?').get('alice');expect(alice.active).toBe(1);
  expect((await pg.query<any>('select count(*)::int n from public.atlas_agent_quota_initializations')).rows[0].n).toBe(1);
  lost=true;const failed=await req('/api/admin/users',{username:'bob',password:'123456',role:'stock'});expect(failed.status).toBe(503);
  const bob:any=sqlite.prepare('select id,active from app_users where username=?').get('bob');expect(bob.active).toBe(0);
  expect((sqlite.prepare('select count(*) n from agent_quota_onboarding where user_id=?').get(bob.id) as any).n).toBe(1);
  env.AGENT_QUOTA_PROVISIONING='off';expect((await req(`/api/admin/users/${bob.id}`,{active:true},'PUT')).status).toBe(409);env.AGENT_QUOTA_PROVISIONING='supabase';
  owner=false;expect((await req(`/api/admin/users/${bob.id}/agent-quota-retry`,{})).status).toBe(403);owner=true;
  lost=false;expect((await req(`/api/admin/users/${bob.id}/agent-quota-retry`,{})).status).toBe(200);
  expect((sqlite.prepare('select active from app_users where id=?').get(bob.id) as any).active).toBe(1);
  expect((sqlite.prepare('select count(*) n from agent_quota_onboarding where user_id=?').get(bob.id) as any).n).toBe(0);
  // Selecting the production quota path alone must still provision new users
  // and fence admin-to-limited transitions, even without the onboarding flag.
  env.AGENT_QUOTA_PROVISIONING='off';env.AGENT_QUOTA_STORAGE='supabase';
  expect((await req('/api/admin/users',{username:'diane',password:'123456',role:'user'})).status).toBe(200);
  const diane:any=sqlite.prepare('select id,active from app_users where username=?').get('diane');expect(diane.active).toBe(1);
  expect((await pg.query<any>('select count(*)::int n from public.atlas_agent_quota_initializations where account_id=$1',[`deployment:${env.AGENT_QUOTA_NAMESPACE}:user:${diane.id}`])).rows[0].n).toBe(1);
  const before=calls;expect((await req('/api/admin/users',{username:'admin2',password:'123456',role:'admin'})).status).toBe(200);
  expect(calls).toBe(before);const admin:any=sqlite.prepare('select id,active from app_users where username=?').get('admin2');expect(admin.active).toBe(1);
  expect((await req(`/api/admin/users/${admin.id}`,{role:'user'},'PUT')).status).toBe(409);
  offline=true;expect((await req('/api/admin/users',{username:'carol',password:'123456',role:'user'})).status).toBe(503);
  const carol:any=sqlite.prepare('select id,active from app_users where username=?').get('carol');expect(carol.active).toBe(0);
  expect((await req(`/api/admin/users/${carol.id}/agent-quota-retry`,{})).status).toBe(503);
  sqlite.prepare('insert into app_config values (?, ?)').run('agent_ui_preferences_v1:carol', '{}');
  failBatch=true;expect((await req(`/api/admin/users/${carol.id}`,{},'DELETE')).status).toBe(503);failBatch=false;
  expect((sqlite.prepare('select count(*) n from agent_quota_onboarding where user_id=?').get(carol.id) as any).n).toBe(1);
  expect((sqlite.prepare('select count(*) n from app_config where key = ?').get('agent_ui_preferences_v1:carol') as any).n).toBe(1);
  expect((await req(`/api/admin/users/${carol.id}`,{},'DELETE')).status).toBe(200);
  expect((sqlite.prepare('select count(*) n from app_config where key = ?').get('agent_ui_preferences_v1:carol') as any).n).toBe(0);
  expect((sqlite.prepare('select count(*) n from agent_quota_onboarding where user_id=?').get(carol.id) as any).n).toBe(0);
 } finally {vi.unstubAllGlobals();sqlite.close();await pg.close();}
});
