import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

it('installs Agent knowledge once, preserving other tables and rejecting any existing names',async()=>{
 const db=new PGlite();
 try {
  await db.exec('create role anon;create role authenticated;create role service_role;create table public.journal_sentinel (value text);insert into public.journal_sentinel values (\'keep\');');
  const sql=readFileSync('supabase/agent-knowledge-install.sql','utf8');
  await db.exec(sql);
  expect((await db.query<any>('select value from public.journal_sentinel')).rows[0].value).toBe('keep');
  const privileges=(await db.query<any>("select has_table_privilege('service_role','public.atlas_agent_knowledge_items','select') as direct, has_function_privilege('anon','public.atlas_agent_knowledge_put(text,text,text,text,text,text)','execute') as anon, has_function_privilege('service_role','public.atlas_agent_knowledge_put(text,text,text,text,text,text)','execute') as server")).rows[0];
  expect(privileges).toEqual({direct:false,anon:false,server:true});
  const id='a'.repeat(32);
  expect((await db.query<any>('select public.atlas_agent_knowledge_put($1,$2,$3,$4,$5,$6) v',['test','user:1',id,'memory','encrypted',null])).rows[0].v).toEqual({ok:true,version:'1'});
  await expect(db.exec(sql)).rejects.toThrow('existing object requires review');await db.exec('rollback');
  expect((await db.query<any>('select ciphertext from public.atlas_agent_knowledge_items')).rows[0].ciphertext).toBe('encrypted');
 } finally {await db.close();}
});
it('does not replace a pre-existing function or table when installation is unsafe',async()=>{
 const db=new PGlite();
 try {
  await db.exec("create role anon;create role authenticated;create role service_role;create function public.atlas_agent_knowledge_get(text) returns text language sql as $$ select 'preserve'::text $$;");
  await expect(db.exec(readFileSync('supabase/agent-knowledge-install.sql','utf8'))).rejects.toThrow('existing object requires review');await db.exec('rollback');
  expect((await db.query<any>("select public.atlas_agent_knowledge_get('x') v")).rows[0].v).toBe('preserve');
  expect((await db.query<any>("select to_regclass('public.atlas_agent_knowledge_items') is null as absent")).rows[0].absent).toBe(true);
 } finally {await db.close();}
});
