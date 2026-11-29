import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

it('reserves both UTC windows, enforces both limits, and never releases unknown calls', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    const sql = readFileSync('supabase/agent-quota-reservations-draft.sql', 'utf8'); await db.exec(sql); await db.exec(sql);
    const call = async (fn: string, account: string, operation: string, amount: number) => (await db.query<any>(`select public.${fn}($1,$2,$3) as v`, [account, operation, amount])).rows[0].v;
    const reserve = (a: string, id: string, n: number) => call('atlas_agent_quota_reserve', a, id, n);
    const settle = (a: string, id: string, n: number) => call('atlas_agent_quota_settle', a, id, n);
    const a = 'tenant:user:47', id = 'a'.repeat(32), other = 'b'.repeat(32);
    expect(await reserve(a, id, 39000)).toMatchObject({ ok: true, replayed: false });
    expect(await reserve(a, id, 39000)).toMatchObject({ ok: true, replayed: true });
    expect(await reserve(a, id, 38000)).toMatchObject({ ok: false, conflict: true });
    expect(await reserve(a, other, 1001)).toMatchObject({ ok: false, quota_exceeded: true });
    expect(await reserve('tenant:user:48', other, 1001)).toMatchObject({ ok: true });
    expect(await settle(a, id, 39001)).toMatchObject({ ok: false, exceeds_reservation: true });
    expect(await reserve(a, other, 1001)).toMatchObject({ ok: false, quota_exceeded: true });
    expect(await settle(a, id, 1000)).toMatchObject({ ok: true, replayed: false });
    expect(await settle(a, id, 1000)).toMatchObject({ ok: true, replayed: true });
    expect(await settle(a, id, 900)).toMatchObject({ ok: false, conflict: true });
    expect(await reserve(a, other, 39000)).toMatchObject({ ok: true });
    const counts = await db.query<any>("select kind, used::int, reserved::int from public.atlas_agent_quota_periods where account_id=$1 order by kind", [a]);
    expect(counts.rows).toEqual([{ kind: 'day', used: 1000, reserved: 39000 }, { kind: 'week', used: 1000, reserved: 39000 }]);
    await db.query("update public.atlas_agent_quota_periods set used=199999, reserved=0 where account_id=$1 and kind='week'", [a]);
    await db.query("update public.atlas_agent_quota_periods set used=0, reserved=0 where account_id=$1 and kind='day'", [a]);
    expect(await reserve(a, 'c'.repeat(32), 2)).toMatchObject({ ok: false, quota_exceeded: true });
    const attempts = await Promise.all([reserve('tenant:user:99', 'd'.repeat(32), 30000), reserve('tenant:user:99', 'e'.repeat(32), 30000)]);
    expect(attempts.filter(r => r.ok)).toHaveLength(1);
    expect(attempts.filter(r => r.quota_exceeded)).toHaveLength(1);
    const grants = await db.query<any>("select has_table_privilege('service_role','public.atlas_agent_quota_reservations','select') as direct, has_function_privilege('anon','public.atlas_agent_quota_reserve(text,text,integer)','execute') as anon, has_function_privilege('service_role','public.atlas_agent_quota_reserve(text,text,integer)','execute') as service");
    expect(grants.rows[0]).toEqual({ direct: false, anon: false, service: false });
  } finally { await db.close(); }
});
