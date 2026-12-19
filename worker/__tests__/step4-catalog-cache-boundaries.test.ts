import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { registerCatalogRoutes } from '../routes/catalog';
import { registerProductsScanRoutes } from '../routes/productsScan';
import { afterBusinessMutation } from '../lib/delete-coord';
import { runInDataScope } from '../lib/dataScope';

vi.mock('../lib/reliability', () => ({ proactiveFtsHealth: vi.fn(), ensureProductSearchIndex: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const env = { CACHE_BACKEND: 'upstash', UPSTASH_REDIS_REST_URL: 'https://step4-test.upstash.io', UPSTASH_REDIS_REST_TOKEN: 'test-token-only' };
function redis() {
  const values = new Map<string, string>();
  const calls: unknown[][] = [];
  let fail: string | null = null;
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: RequestInit) => {
    const command = JSON.parse(String(init.body)) as unknown[]; calls.push(command);
    if (command[0] === fail) return Response.json({ error: 'provider temporary error' }, { status: 503 });
    if (command[0] === 'GET') return Response.json({ result: values.get(String(command[1])) ?? null });
    if (command[0] === 'SET') { values.set(String(command[1]), String(command[2])); return Response.json({ result: 'OK' }); }
    if (command[0] === 'EVAL') { const key = String(command[3]); const value = Math.max(Number(values.get(key) || 1), Number(command[4])) + 1; values.set(key, String(value)); return Response.json({ result: value }); }
    return Response.json({ error: 'unsupported' }, { status: 400 });
  }));
  return { calls, values, fail(value: string | null) { fail = value; } };
}
function setup(name: string) {
  const state = { name, price: 42, reads: 0 };
  const columns = ['id', 'sku', 'name', 'barcode', 'category', 'unit', 'price', 'stock_quantity', 'low_stock_threshold', 'parent_id', 'variant_label', 'is_active', 'track_inventory', 'tax_rate'];
  const db = { prepare(sql: string) { return { bind() { return this; }, async all() {
    if (/pragma.*table/i.test(sql)) return { results: columns.map(col => ({ name: col })) };
    if (/FROM products/i.test(sql)) { state.reads++; return { results: [{ id: 1, name: state.name, price: state.price, stock_quantity: 3 }] }; }
    return { results: [] };
  }, async first() { return null; }, async run() { return { success: true }; } }; } };
  const app = new Hono<any>();
  const role = (header?: string) => ({ role: header || 'user' });
  registerProductsScanRoutes(app, { sessionUserFromHeader: role, refreshLimitGate: () => null } as any);
  registerCatalogRoutes(app, { sessionUserFromHeader: role, ensureCatalogTables: async () => {} } as any);
  const request = async (scope: string, path: string, caller: string) => runInDataScope(scope, async () => {
    const response = await app.request(path, { headers: { Authorization: caller } }, { ...env, DB: db });
    return { status: response.status, body: await response.json() as any };
  });
  return { state, request };
}

it('scrubs product list cache hits per role and bypasses failed bumps within the scope', async () => {
  const provider = redis(); const a = setup('scope A'); const b = setup('scope B');
  const scopeA = `demo:a-${crypto.randomUUID()}`, scopeB = `demo:b-${crypto.randomUUID()}`;
  const get = (instance: typeof a, scope: string, role: string) => instance.request(scope, '/api/products?fields=mobile', role);
  const owner = await get(a, scopeA, 'owner');
  expect(owner.body.data[0]).toMatchObject({ name: 'scope A', price: 42 });
  const stock = await get(a, scopeA, 'stock');
  expect(stock.body.meta.cache).toBe('hit'); expect(stock.body.data[0]).not.toHaveProperty('price');
  expect((await get(b, scopeB, 'owner')).body.data[0].name).toBe('scope B');
  a.state.name = 'fresh A'; a.state.price = 64;
  provider.fail('EVAL');
  await runInDataScope(scopeA, () => afterBusinessMutation(undefined, env));
  const fallback = await get(a, scopeA, 'user');
  expect(fallback.body.meta.cache).toBe('miss'); expect(fallback.body.data[0]).toMatchObject({ name: 'fresh A' });
  expect(fallback.body.data[0]).not.toHaveProperty('price');
  expect((await get(b, scopeB, 'owner')).body.data[0].name).toBe('scope B');
  provider.fail(null);
  await runInDataScope(scopeA, () => afterBusinessMutation(undefined, env));
  expect((await get(a, scopeA, 'owner')).body.data[0]).toMatchObject({ name: 'fresh A', price: 64 });
  expect(provider.calls.some(c => c[0] === 'EVAL' && c[3] === `${scopeA}|cache:gen`)).toBe(true);
});

it('catalog products remain uncached and role-scrubbed even if the provider is unavailable', async () => {
  const provider = redis(); provider.fail('GET');
  const a = setup('catalog'); const scope = `demo:catalog-${crypto.randomUUID()}`;
  expect((await a.request(scope, '/api/catalog/products', 'owner')).body.data[0].price).toBe(42);
  expect((await a.request(scope, '/api/catalog/products', 'stock')).body.data[0]).not.toHaveProperty('price');
  expect(a.state.reads).toBe(2); expect(provider.calls).toHaveLength(0);
});

it('serves and scrubs D1 product rows if generation lookup fails, without caching them', async () => {
  const provider = redis(); provider.fail('GET'); const a = setup('provider down');
  const scope = `demo:failure-${crypto.randomUUID()}`;
  const user = await a.request(scope, '/api/products?fields=mobile', 'user');
  expect(user.status).toBe(200); expect(user.body.data[0]).toMatchObject({ name: 'provider down' });
  expect(user.body.data[0]).not.toHaveProperty('price');
  expect((await a.request(scope, '/api/products?fields=mobile', 'owner')).body.data[0].price).toBe(42);
  expect(a.state.reads).toBe(2);
  expect(provider.calls.every(c => c[0] === 'GET' && c[1] === `${scope}|cache:gen`)).toBe(true);
});


it('treats malformed cached product lists as misses instead of failing or exposing them', async () => {
  for (const bad of [{ secret: 'not-a-product-list' }, [null], [['nested']]]) {
    const provider = redis(); const a = setup('from D1');
    const scope = `demo:malformed-${crypto.randomUUID()}`;
    provider.values.set(`${scope}|products:p:m6-actors-images-price-dual-unit:300:g1`, JSON.stringify(bad));
    const result = await a.request(scope, '/api/products?fields=mobile', 'stock');
    expect(result.status).toBe(200); expect(result.body.meta.cache).toBe('miss');
    expect(result.body.data[0]).toMatchObject({ name: 'from D1' });
    expect(result.body.data[0]).not.toHaveProperty('price');
    expect(JSON.stringify(result.body)).not.toContain('not-a-product-list');
    expect(a.state.reads).toBe(1);
  }
});

it('keeps role scrubbing and invalidates local product data after a failed provider write', async () => {
  const provider = redis(); provider.fail('SET'); const a = setup('before mutation');
  const scope = `demo:write-failure-${crypto.randomUUID()}`;
  const path = '/api/products?fields=mobile';
  expect((await a.request(scope, path, 'owner')).body.data[0]).toMatchObject({ name: 'before mutation', price: 42 });
  const stock = await a.request(scope, path, 'stock');
  expect(stock.body.meta.cache).toBe('hit');
  expect(stock.body.data[0]).not.toHaveProperty('price');
  a.state.name = 'after mutation'; a.state.price = 70;
  provider.fail(null);
  await runInDataScope(scope, () => afterBusinessMutation(undefined, env));
  const updated = await a.request(scope, path, 'owner');
  expect(updated.body.meta.cache).toBe('miss');
  expect(updated.body.data[0]).toMatchObject({ name: 'after mutation', price: 70 });
  expect((await a.request(scope, path, 'user')).body.data[0]).not.toHaveProperty('price');
  expect(provider.calls.some(c => c[0] === 'EVAL' && c[3] === `${scope}|cache:gen`)).toBe(true);
});

it('models separate isolate generation memos: stale until refresh, but every response is scrubbed', async () => {
  vi.useFakeTimers();
  try {
    redis();
    // Independent module instances model separate isolate-local state, not distinct data scopes.
    vi.resetModules();
    const firstCache = await import('../lib/cache'); const firstScope = await import('../lib/dataScope');
    vi.resetModules();
    const secondCache = await import('../lib/cache'); const secondScope = await import('../lib/dataScope');
    const { scrubProductForRole } = await import('../lib/inventory-policy');
    const scope = `demo:isolates-${crypto.randomUUID()}`; const key = 'products:synthetic';
    await firstScope.runInDataScope(scope, async () => {
      const gen = await firstCache.getCacheGen(undefined, env);
      await firstCache.doCachePut(undefined, key, [{ id: 1, price: 42, name: 'old' }], 180, gen, env);
    });
    const readSecond = () => secondScope.runInDataScope(scope, () => secondCache.doCacheGet<any[]>(undefined, key, 180, env));
    expect(scrubProductForRole((await readSecond())![0], 'stock')).not.toHaveProperty('price');
    await firstScope.runInDataScope(scope, async () => {
      await firstCache.bumpCacheGen(undefined, env);
      const gen = await firstCache.getCacheGen(undefined, env);
      await firstCache.doCachePut(undefined, key, [{ id: 1, price: 77, name: 'new' }], 180, gen, env);
    });
    const stale = (await readSecond())![0];
    expect(stale.name).toBe('old'); expect(scrubProductForRole(stale, 'user')).not.toHaveProperty('price');
    vi.advanceTimersByTime(120_001);
    const converged = (await readSecond())![0];
    expect(converged).toMatchObject({ name: 'new', price: 77 });
    expect(scrubProductForRole(converged, 'stock')).not.toHaveProperty('price');
  } finally { vi.useRealTimers(); }
});
