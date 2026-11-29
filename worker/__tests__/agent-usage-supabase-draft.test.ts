import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

it('records isolated, idempotent per-model usage without inventing cached-token values', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    const sql = readFileSync('supabase/agent-usage-draft.sql', 'utf8'); await db.exec(sql); await db.exec(sql);
    const record = async (account: string, id: string, input: number, cached: number | null) => (await db.query<any>('select public.atlas_agent_usage_record($1,$2,$3,$4,$5,$6) as v', [account, id, 'model-a', input, 7, cached])).rows[0].v;
    const id = 'a'.repeat(32);
    expect(await record('tenant:user:47', id, 20, null)).toEqual({ ok: true, replayed: false });
    expect(await record('tenant:user:47', id, 20, null)).toEqual({ ok: true, replayed: true });
    expect(await record('tenant:user:47', id, 21, null)).toEqual({ ok: false, conflict: true });
    expect(await record('tenant:user:48', id, 20, 3)).toEqual({ ok: true, replayed: false });
    const summary = async (account: string) => (await db.query<any>('select public.atlas_agent_usage_summary($1) as v', [account])).rows[0].v;
    expect(await summary('tenant:user:47')).toMatchObject([{ model: 'model-a', calls: 1, input_tokens: 20, output_tokens: 7, cached_tokens: null, cached_unknown_calls: 1 }]);
    expect(await summary('tenant:user:48')).toMatchObject([{ model: 'model-a', calls: 1, cached_tokens: 3, cached_unknown_calls: 0 }]);
    expect(await summary('tenant:user:49')).toEqual([]);
    await expect(record('tenant:user:47', 'b'.repeat(32), 2, 3)).rejects.toThrow();
    const grants = await db.query<any>("select has_table_privilege('service_role','public.atlas_agent_usage_events','select') as direct, has_function_privilege('anon','public.atlas_agent_usage_summary(text)','execute') as anon, has_function_privilege('service_role','public.atlas_agent_usage_summary(text)','execute') as service");
    expect(grants.rows[0]).toEqual({ direct: false, anon: false, service: true });
  } finally { await db.close(); }
});
