import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import app from '../index';

const SQLITE_MODULE = ['node:', 'sqlite'].join('');
const { DatabaseSync } = (await import(SQLITE_MODULE)) as { DatabaseSync: new (path: string) => any };
const token = 'private-upstash-token-for-test';
const endpoint = 'https://upstash-route-test.upstash.io';
const ip = '203.0.113.227';
function dbFor(database: any) {
  return {
    prepare(sql: string) {
      let args: any[] = [];
      const stmt: any = {
        bind(...a: any[]) { args = a; return stmt; },
        async first() { return database.prepare(sql).get(...args) || null; },
        async all() { return { results: database.prepare(sql).all(...args).map((r: any) => ({ ...r })) }; },
        async run() { const r = database.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
      };
      return stmt;
    },
    async batch(stmts: any[]) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}
async function digest(s: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map(b => b.toString(16).padStart(2, '0')).join('');
}

describe('read routes when Upstash fails', () => {
  let sqlite: any;
  let env: any;
  let auth: string;
  beforeAll(async () => {
    sqlite = new DatabaseSync(':memory:');
    const dir = new URL('../../migrations/', import.meta.url);
    for (const f of readdirSync(dir).filter(n => n.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(f, dir), 'utf8'));
    sqlite.exec("INSERT INTO products (sku, name, stock_quantity, low_stock_threshold, cost) VALUES ('FALLBACK-SKU', 'Fallback product', 2, 5, 7); INSERT INTO mobile_actions (type, title) VALUES ('stock_check', 'Fallback stock count');");
    env = { DB: dbFor(sqlite), ADMIN_PASSWORD: 'OwnerPass123!', EMAIL: { send: async () => ({}) }, CACHE_BACKEND: 'upstash', UPSTASH_REDIS_REST_URL: endpoint, UPSTASH_REDIS_REST_TOKEN: token };
    const material = await digest('owner-key|admin|OwnerPass123!');
    const proof = await digest(`proof|admin|owner|${material}|${ip}|none`);
    auth = btoa(`stock-auth-v2|admin|owner|${ip}|none|${proof}`);
  });
  afterAll(() => sqlite.close());
  async function request(path: string, bindings = env) {
    const res = await app.fetch(new Request(`http://test.local${path}`, { headers: { 'CF-Connecting-IP': ip, Authorization: `Bearer ${auth}` } }), bindings, { waitUntil() {}, passThroughOnException() {} } as any);
    return { status: res.status, body: await res.json() as any };
  }
  it('serves reads from D1 when fetch rejects with a sanitized TypeError', async () => {
    const fetcher = vi.fn(async () => { throw new TypeError(`secret ${token} at ${endpoint}`); });
    vi.stubGlobal('fetch', fetcher);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const path of ['/api/mobile-actions', '/api/alerts', '/api/dashboard', '/api/metrics/daily?days=7']) {
        const before = fetcher.mock.calls.length;
        const result = await request(path);
        if (path !== '/api/alerts') expect(fetcher.mock.calls.length, path).toBeGreaterThan(before);
        expect(result.status, `${path}: ${JSON.stringify(result.body)}`).toBe(200);
        expect(result.body.success).toBe(true);
        if (path === '/api/mobile-actions') expect(result.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Fallback stock count' })]));
        if (path === '/api/alerts') expect(result.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'stock_bas', meta: expect.objectContaining({ sku: 'FALLBACK-SKU' }) })]));
        if (path === '/api/dashboard') expect(result.body.data).toMatchObject({ productCount: 1, lowStockCount: 1, stockValue: 14 });
        if (path.startsWith('/api/metrics/daily')) {
          expect(result.body.data.series.products.at(-1)).toBe(1);
          expect(result.body.data.series.low_stock.at(-1)).toBe(1);
        }
        expect(JSON.stringify(result.body)).not.toContain(token);
        expect(JSON.stringify(result.body)).not.toContain(endpoint);
      }
      expect(fetcher).toHaveBeenCalled();
      expect(log.mock.calls).toContainEqual(['[upstash-cache] REST fetch failed', { errorName: 'TypeError', classification: 'fetch_rejected' }]);
      expect(JSON.stringify(log.mock.calls)).not.toContain(token);
      expect(JSON.stringify(log.mock.calls)).not.toContain(endpoint);
    } finally { vi.unstubAllGlobals(); log.mockRestore(); }
  });
  it('fails closed on malformed bindings without fetching', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    try {
      for (const bindings of [
        { ...env, UPSTASH_REDIS_REST_URL: 'https://evil.example/?secret=x' },
        { ...env, UPSTASH_REDIS_REST_TOKEN: 'bad\nsecret' },
      ]) {
        for (const path of ['/api/mobile-actions?limit=17', '/api/alerts', '/api/dashboard', '/api/metrics/daily?days=8']) {
          const result = await request(path, bindings);
          expect(result.status, path).toBe(200); expect(result.body.success).toBe(true);
          expect(JSON.stringify(result.body)).not.toContain(token);
          expect(JSON.stringify(result.body)).not.toContain('bad\\nsecret');
        }
      }
      expect(fetcher).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
