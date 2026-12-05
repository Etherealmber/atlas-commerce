import { afterEach, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { registerAssistRoutes } from '../routes/assist';
import { DEFAULT_MODELS, readModelSelections, fetchActiveGroqModels, validModels } from '../lib/agentModels';
import { estimateAgentRound } from '../lib/agentQuotaEstimate';

afterEach(() => vi.unstubAllGlobals());
function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("CREATE TABLE app_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)");
  const db: any = { prepare(sql: string) { let args: any[] = []; return { bind(...v: any[]) { args = v; return this; }, async first() { return sqlite.prepare(sql).get(...args) || null; }, async run() { return sqlite.prepare(sql).run(...args); } }; } };
  let admin = true;
  const audits: any[] = [];
  const app = new Hono<any>();
  registerAssistRoutes(app, { requireOwnerOrAdmin: async () => admin ? { ok: true } : { ok: false, response: new Response('', { status: 403 }) }, sessionUserFromHeader: () => ({ username: 'tester', role: admin ? 'admin' : 'user' }), clientIp: () => 'test', writeAudit: async (_db: any, entry: any) => { audits.push(entry); } } as any);
  const env = { DB: db, GROQ_API_KEY: 'server-secret' };
  const request = (method = 'GET', body?: unknown) => app.request('/api/admin/agent/models', { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
  return { sqlite, db, request, audits, setAdmin: (v: boolean) => { admin = v; } };
}
const catalog = (...ids: string[]) => Response.json({ data: ids.map(id => ({ id, active: true })) });

it('checks provider availability, preserves separate choices, saves and audits only verified compatible models', async () => {
 const f = fixture();
 try {
  const fetcher = vi.fn(async (_url: any, init: any) => { expect(init.headers.Authorization).toBe('Bearer server-secret'); return catalog('qwen/qwen3.8-27b', 'openai/gpt-oss-20b'); });
  vi.stubGlobal('fetch', fetcher);
  let r = await f.request(); expect(r.status).toBe(200);
  const data: any = await r.json(); expect(data.data.selections).toEqual(DEFAULT_MODELS);
  expect(data.data.models.find((m: any) => m.id === 'openai/gpt-oss-120b').available).toBe(false);
  const selections = { ...DEFAULT_MODELS, agent: 'openai/gpt-oss-20b' };
  r = await f.request('PUT', selections); expect(r.status).toBe(200);
  expect(await readModelSelections(f.db)).toEqual(selections); expect(f.audits[0].action).toBe('agent.models_update');
  expect((await f.request('PUT', { ...selections, identity: 'openai/gpt-oss-20b' })).status).toBe(400);
  expect((await f.request('PUT', { ...selections, agent: 'openai/gpt-oss-120b' })).status).toBe(409);
  f.setAdmin(false); expect((await f.request()).status).toBe(403); expect((await f.request('PUT', selections)).status).toBe(403);
 } finally { f.sqlite.close(); }
});
it('does not treat an outage as retirement or change the saved model', async () => {
 const f = fixture();
 try {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network'); }));
  const data: any = await (await f.request()).json(); expect(data.data.checked_at).toBeNull(); expect(data.data.models.every((m: any) => m.available === null)).toBe(true);
  expect((await f.request('PUT', DEFAULT_MODELS)).status).toBe(503);
  expect(await readModelSelections(f.db)).toEqual(DEFAULT_MODELS);
 } finally { f.sqlite.close(); }
});
it('rejects malformed provider catalogs and invalid settings; estimates text models but never unsupported images', async () => {
 vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'bad' })));
 await expect(fetchActiveGroqModels('key')).rejects.toThrow();
 expect(validModels({ ...DEFAULT_MODELS, invoice: 'arbitrary' })).toBe(false);
 const model = 'openai/gpt-oss-20b';
 expect(estimateAgentRound({ model, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hello' }], max_tokens: 100 }) })).toBeGreaterThan(100);
 expect(() => estimateAgentRound({ model, body: JSON.stringify({ model, messages: [{ url: 'data:image/png;base64,AAAA' }], max_tokens: 100 }) })).toThrow();
});

it('discovers and tests new models with synthetic data, replaces retired selections, and allows the tested choices', async () => {
 const f = fixture();
 try {
  const calls: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
    if (String(url).endsWith('/models')) return catalog('vendor/vision', 'openai/gpt-oss-20b');
    const body = JSON.parse(init.body); calls.push(body);
    if (body.tools) return Response.json({ choices: [{ message: { tool_calls: [{ function: { name: 'atlas_test', arguments: '{}' } }] } }] });
    return Response.json({ choices: [{ message: { content: 'red' } }] });
  }));
  const env = { DB: f.db, GROQ_API_KEY: 'server-secret' };
  const app = new Hono<any>(); registerAssistRoutes(app, { requireOwnerOrAdmin: async () => ({ ok: true }), sessionUserFromHeader: () => ({ username: 'refresh-test', role: 'admin' }), clientIp: () => 'test', writeAudit: async () => {} } as any);
  const r = await app.request('/api/admin/agent/models/refresh', { method: 'POST' }, env);
  expect(r.status).toBe(200); const payload: any = await r.json();
  expect(calls).toHaveLength(2);
  expect(JSON.stringify(calls)).not.toContain('national_id');
  expect(payload.data.models.find((m: any) => m.id === 'vendor/vision')).toMatchObject({ agent: true, vision: true, available: true });
  expect(payload.data.selections).toEqual({ agent: 'openai/gpt-oss-20b', agent_vision: 'vendor/vision', identity: 'vendor/vision', invoice: 'vendor/vision', description: 'openai/gpt-oss-20b' });
  expect(await readModelSelections(f.db)).toEqual(payload.data.selections);
  expect((await f.request('PUT', { agent: 'vendor/vision', identity: 'vendor/vision', invoice: 'vendor/vision' })).status).toBe(200);
 } finally { f.sqlite.close(); }
});

it('upgrades old settings without changing existing choices or clobbering the image selection on old-client saves', async () => {
 const f = fixture();
 try {
  vi.stubGlobal('fetch', vi.fn(async () => catalog('qwen/qwen3.8-27b', 'openai/gpt-oss-20b')));
  const legacy = { agent: 'qwen/qwen3.8-27b', identity: 'qwen/qwen3.8-27b', invoice: 'qwen/qwen3.8-27b' };
  f.sqlite.prepare('INSERT INTO app_config (key,value) VALUES (?,?)').run('agent_models_v1', JSON.stringify(legacy));
  expect(await readModelSelections(f.db)).toEqual({ ...legacy, agent_vision: 'qwen/qwen3.8-27b', description: legacy.agent });
  expect((await f.request('PUT', { ...legacy, agent: 'openai/gpt-oss-20b' })).status).toBe(200);
  expect(await readModelSelections(f.db)).toEqual({ ...legacy, agent: 'openai/gpt-oss-20b', agent_vision: 'qwen/qwen3.8-27b', description: legacy.agent });
  expect((await f.request('PUT', { ...legacy, agent_vision: 'openai/gpt-oss-20b' })).status).toBe(400);
 } finally { f.sqlite.close(); }
});

it('reconciles old stored settings without overwriting unchanged legacy values', async () => {
 const f = fixture();
 try {
  const legacy = { agent: 'qwen/qwen3.8-27b', identity: 'qwen/qwen3.8-27b', invoice: 'qwen/qwen3.8-27b' };
  f.sqlite.prepare('INSERT INTO app_config (key,value) VALUES (?,?)').run('agent_models_v1', JSON.stringify(legacy));
  const { reconcileModelSelections } = await import('../lib/agentModels');
  const next = await reconcileModelSelections(f.db, ['openai/gpt-oss-20b'], []);
  expect(next).toMatchObject({ agent: 'openai/gpt-oss-20b', agent_vision: 'qwen/qwen3.8-27b', identity: legacy.identity, invoice: legacy.invoice });
 } finally { f.sqlite.close(); }
});

it('retains independent description selection when older clients save and upgrades four-field settings', async () => {
 const f = fixture();
 try {
  vi.stubGlobal('fetch', vi.fn(async () => catalog('qwen/qwen3.8-27b', 'openai/gpt-oss-20b')));
  const old = { agent: 'qwen/qwen3.8-27b', agent_vision: 'qwen/qwen3.8-27b', identity: 'qwen/qwen3.8-27b', invoice: 'qwen/qwen3.8-27b' };
  f.sqlite.prepare('INSERT INTO app_config (key,value) VALUES (?,?)').run('agent_models_v1', JSON.stringify(old));
  expect(await readModelSelections(f.db)).toEqual({ ...old, description: old.agent });
  const selected = { ...old, description: 'openai/gpt-oss-20b' };
  expect((await f.request('PUT', selected)).status).toBe(200);
  expect((await f.request('PUT', old)).status).toBe(200);
  expect(await readModelSelections(f.db)).toEqual(selected);
  expect((await f.request('PUT', { ...selected, description: 'arbitrary/model' })).status).toBe(400);
 } finally { f.sqlite.close(); }
});
