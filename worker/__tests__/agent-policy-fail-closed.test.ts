import { expect, it } from 'vitest';
import { agentAccessVerdict } from '../routes/assist';

function currentControl(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return {
    username: 'alice', blocked: 0, daily_tokens: 2, weekly_tokens: 3,
    daily_date: now.toISOString().slice(0, 10), weekly_start: monday.toISOString().slice(0, 10),
    ...overrides,
  };
}

function controlDb(row: Record<string, unknown>) {
  return {
    prepare(sql: string) {
      return {
        bind() { return this; },
        async run() { return { success: true, meta: { changes: 1 } }; },
        async first() { return sql.includes('SELECT * FROM agent_controls') ? row : null; },
      };
    },
  } as any;
}

it('fails closed if D1 controls or server quota cannot be read, and never consults a legacy quota object', async () => {
  const broken = { prepare() { return { async run() { throw new Error('offline'); } }; } } as any;
  for (const role of ['user', 'admin', 'owner']) {
    const result = await agentAccessVerdict({} as any, broken, 'alice', role);
    expect(result).toMatchObject({ ok: false, status: 503, payload: { code: 'AGENT_POLICY_UNAVAILABLE' } });
  }

  const calls: string[] = [];
  const legacyQuota = { idFromName: () => 'unused', get: () => ({ fetch: async (url: string) => { calls.push(url); throw new Error('legacy quota must not be called'); } }) };
  const env = { AGENT_QUOTA_HUB: legacyQuota } as any;
  expect(await agentAccessVerdict(env, controlDb(currentControl()), 'alice', 'user')).toEqual({ ok: true });
  expect(await agentAccessVerdict(env, controlDb(currentControl()), 'alice', 'admin')).toEqual({ ok: true });
  expect(calls).toEqual([]);

  expect(await agentAccessVerdict(env, controlDb(currentControl({ daily_tokens: -1 })), 'alice', 'user'))
    .toMatchObject({ ok: false, status: 503, payload: { code: 'AGENT_POLICY_UNAVAILABLE' } });
  expect(await agentAccessVerdict(env, controlDb(currentControl({ blocked: 1 })), 'alice', 'admin'))
    .toMatchObject({ ok: false, status: 403, payload: { code: 'AGENT_BLOCKED' } });
});
