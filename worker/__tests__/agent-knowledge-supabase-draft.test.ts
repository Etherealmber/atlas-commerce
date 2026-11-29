import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

it('isolates encrypted knowledge records and rejects stale writes and deletes', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role');
    const sql = readFileSync('supabase/agent-knowledge-draft.sql','utf8'); await db.exec(sql); await db.exec(sql);
    const id='a'.repeat(32), other='b'.repeat(32);
    const put=async (ns:string, owner:string, item:string, kind:string, value:string, version:string|null) => (await db.query<any>('select public.atlas_agent_knowledge_put($1,$2,$3,$4,$5,$6) v',[ns,owner,item,kind,value,version])).rows[0].v;
    const page=async (ns:string,owner:string,after:string|null=null,limit=50) => (await db.query<any>("select public.atlas_agent_knowledge_page($1,$2,'memory',$3,$4) v",[ns,owner,after,limit])).rows[0].v;
    const del=async (owner:string,version:string) => (await db.query<any>('select public.atlas_agent_knowledge_delete($1,$2,$3,$4,$5) v',['deployment',owner,id,'memory',version])).rows[0].v;
    expect(await put('deployment','user:1',id,'memory','encrypted-one',null)).toEqual({ok:true,version:'1'});
    expect(await put('deployment','user:1',id,'memory','bad',null)).toMatchObject({ok:false,conflict:true});
    expect(await put('deployment','user:1',id,'doc','bad','1')).toMatchObject({ok:false,conflict:true});
    expect(await put('deployment','user:1',id,'memory','encrypted-two','1')).toEqual({ok:true,version:'2'});
    expect(await put('deployment','user:1',id,'memory','bad','1')).toMatchObject({ok:false,conflict:true});
    await put('deployment','user:1',other,'memory','encrypted-three',null);
    await put('deployment','user:2',id,'memory','other-user',null);
    await put('another','user:1',id,'memory','other-tenant',null);
    expect(await page('deployment','user:1',null,1)).toMatchObject([{id,ciphertext:'encrypted-two',version:'2'}]);
    expect(await page('deployment','user:1',id,1)).toMatchObject([{id:other,ciphertext:'encrypted-three'}]);
    expect(await page('deployment','user:2')).toMatchObject([{id,ciphertext:'other-user'}]);
    expect(await page('another','user:1')).toMatchObject([{id,ciphertext:'other-tenant'}]);
    expect(await del('user:1','1')).toMatchObject({ok:false,conflict:true});
    expect(await del('user:1','2')).toEqual({ok:true});
    expect(await put('deployment','user:1',id,'memory','resurrect',null)).toMatchObject({ok:false,conflict:true});
    expect(await put('deployment','user:1',id,'memory','resurrect','2')).toMatchObject({ok:false,conflict:true});
    expect(await page('deployment','user:1')).toHaveLength(1);
    expect(await page('deployment','user:2')).toHaveLength(1);
    const grants=(await db.query<any>("select has_table_privilege('service_role','public.atlas_agent_knowledge_items','select') direct, has_function_privilege('authenticated','public.atlas_agent_knowledge_put(text,text,text,text,text,text)','execute') client, has_function_privilege('service_role','public.atlas_agent_knowledge_put(text,text,text,text,text,text)','execute') service")).rows[0];
    expect(grants).toEqual({direct:false,client:false,service:true});
  } finally { await db.close(); }
});
