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
