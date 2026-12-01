import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

it('atomically records scoped CAS receipts and refuses mismatched replays, stale writes and closed threads', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    for (const file of ['supabase/agent-preparation.sql', 'supabase/agent-rpc-draft.sql', 'supabase/agent-operation-receipts-draft.sql']) await db.exec(readFileSync(file, 'utf8'));
    await db.exec(readFileSync('supabase/agent-operation-receipts-draft.sql', 'utf8'));
    const op = 'a'.repeat(32), op2 = 'b'.repeat(32), hash = '1'.repeat(64), other = '2'.repeat(64);
    const put = async (user: string, id: string, fingerprint: string, expected: string | null) => (await db.query<any>('select public.atlas_agent_put_with_receipt($1,$2,$3,$4,$5,$6,$7) result', [user, 'thread', id, fingerprint, 'encrypted', expected, 'encrypted-summary'])).rows[0].result;
    const get = async (user: string, id: string) => (await db.query<any>('select public.atlas_agent_get_write_receipt($1,$2,$3) result', [user, 'thread', id])).rows[0].result;
    expect(await put('alice', op, hash, null)).toEqual({ ok: true, operation_id: op, version: '1', current_version: '1', replayed: false });
    expect(await get('bob', op)).toBeNull();
    expect(await put('alice', op, hash, null)).toMatchObject({ ok: true, version: '1', replayed: true });
    expect(await put('alice', op, other, null)).toEqual({ ok: false, conflict: true });
    expect(await put('alice', op2, other, '1')).toMatchObject({ ok: true, version: '2', replayed: false });
    expect(await get('alice', op)).toEqual({ operation_id: op, version: '1', current_version: '2' });
    expect(await put('alice', op, hash, null)).toMatchObject({ version: '1', current_version: '2', replayed: true });
    expect(await put('alice', 'c'.repeat(32), hash, '1')).toEqual({ ok: false, conflict: true });
    expect(await get('alice', 'c'.repeat(32))).toBeNull();
    // Errors must roll back the reservation as well as the snapshot.
    await expect(db.query('select public.atlas_agent_put_with_receipt($1,$2,$3,$4,$5,$6,$7)', ['alice', 'thread', 'd'.repeat(32), hash, '', '2', 'summary'])).rejects.toThrow();
    expect(await get('alice', 'd'.repeat(32))).toBeNull();
    expect((await db.query<any>("select count(*)::int as n from public.atlas_agent_write_receipts where operation_id = $1", ['d'.repeat(32)])).rows[0].n).toBe(0);
    await db.query('select public.atlas_agent_tombstone($1,$2)', ['alice', 'thread']);
    expect(await get('alice', op)).toBeNull();
    expect(await put('alice', op, hash, null)).toEqual({ ok: false, conflict: true });
    expect(await put('bob', op, hash, null)).toMatchObject({ ok: true, version: '1' });
    await db.exec("update public.atlas_agent_conversations set last_activity_at = now() - interval '31 days' where account_id = 'bob'");
    expect(await get('bob', op)).toBeNull();
    expect(await put('bob', op, hash, null)).toEqual({ ok: false, conflict: true });
    const permissions = await db.query<any>("select has_table_privilege('service_role','public.atlas_agent_write_receipts','select') as table_read, has_function_privilege('anon','public.atlas_agent_put_with_receipt(text,text,text,text,text,text,text)','execute') as anon, has_function_privilege('service_role','public.atlas_agent_put_with_receipt(text,text,text,text,text,text,text)','execute') as service");
    expect(permissions.rows[0]).toEqual({ table_read: false, anon: false, service: true });
  } finally { await db.close(); }
});
