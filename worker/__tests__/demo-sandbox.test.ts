/// <reference types="node" />
/**
 * Demo sandbox (« test / test ») — the Durable Object, its SQL engine, the D1
 * proxy, the 15-minute idle reset, daily network caps, token wrapping and cache isolation.
 *
 * DemoHub runs here on top of `node:sqlite` through a tiny fake of the
 * Durable Object storage API, so the very same code path as production
 * (migrations → seed → queries → alarm wipe) is exercised.
 */
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyDemoMigrations, DemoHub, durableSqlBackend } from '../durable/DemoHub';
import { DemoD1, DemoExpiredError, type DemoTransport } from '../lib/demo/demoD1';
import { buildDemoEnv } from '../lib/demo/demoEnv';
import { DEMO_MIGRATIONS } from '../lib/demo/migrations';
import {
  decideDemoSession,
  DEMO_IDLE_MS,
  DEMO_IDLE_MINUTES,
  DEMO_LEGACY_R2_RETENTION_MS,
  DEMO_NETWORK_WINDOW_HOURS,
  formatWait,
  type DemoMeta,
} from '../lib/demo/policy';
import { buildDemoModel, buildDemoSeed, buildEmployeeSeed, buildSnapshotSeed, DEMO_COMPANY, seedDemoData } from '../lib/demo/seed';
import { execScript, runBatch, runStatement, splitSqlStatements, type SqlBackend } from '../lib/demo/sqlEngine';
import { DEMO_TOKEN_PREFIX, configureDemoAi, handleDemoRequest, demoOffLimitsResponse, isDevMachineHost, relinkTicket, rewrapTokens, unwrapDemoToken, wrapDemoToken } from '../lib/demo/gateway';
import { currentDataScope, inDemoScope, runInDataScope, scopedKey } from '../lib/dataScope';
import { checkRefreshLimit } from '../lib/cache';
import { schemaOnce } from '../lib/schema';

// ── node:sqlite fakes ────────────────────────────────────────────────────────

function toSqlite(v: unknown): unknown {
  return v instanceof ArrayBuffer ? new Uint8Array(v) : v;
}
function fromSqlite(v: unknown): unknown {
  if (v instanceof Uint8Array) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
  if (typeof v === 'bigint') return Number(v);
  return v;
}

function execOn(db: DatabaseSync, sql: string, params: unknown[]) {
  const stmt = db.prepare(sql);
  const columns = (stmt.columns?.() || []).map((c: { name: string }) => c.name);
  (stmt as unknown as { setReturnArrays?: (on: boolean) => void }).setReturnArrays?.(true);
  const rows = (stmt.all(...(params.map(toSqlite) as never[])) as unknown as unknown[][]).map((r) =>
    (Array.isArray(r) ? r : Object.values(r as object)).map(fromSqlite),
  );
  return { columns, rows };
}

function sqliteBackend(db = new DatabaseSync(':memory:')): SqlBackend & { db: DatabaseSync } {
  return {
    db,
    run: (sql, params) => execOn(db, sql, params) as never,
    transaction(fn) {
      db.exec('SAVEPOINT t');
      try {
        const out = fn();
        db.exec('RELEASE t');
        return out;
      } catch (e) {
        db.exec('ROLLBACK TO t');
        db.exec('RELEASE t');
        throw e;
      }
    },
  };
}

/** Just enough of DurableObjectState for DemoHub. */
function fakeState() {
  let db = new DatabaseSync(':memory:');
  const kv = new Map<string, unknown>();
  let alarm: number | null = null;
  const state = {
    storage: {
      sql: {
        exec(sql: string, ...params: unknown[]) {
          const r = execOn(db, sql, params);
          return { columnNames: r.columns, raw: () => r.rows[Symbol.iterator]() };
        },
      },
      transactionSync<T>(fn: () => T): T {
        db.exec('SAVEPOINT tx');
        try {
          const out = fn();
          db.exec('RELEASE tx');
          return out;
        } catch (e) {
          db.exec('ROLLBACK TO tx');
          db.exec('RELEASE tx');
          throw e;
        }
      },
      async get<T>(k: string) { return kv.get(k) as T | undefined; },
      async put(k: string, v: unknown) { kv.set(k, structuredClone(v)); },
      async delete(k: string) { return kv.delete(k); },
      async deleteAll() { kv.clear(); alarm = null; db.close(); db = new DatabaseSync(':memory:'); },
      async getAlarm() { return alarm; },
      async setAlarm(t: number) { alarm = t; },
    },
  };
  return {
    state: state as unknown as DurableObjectState,
    tables: () => (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((r) => r.name),
    alarm: () => alarm,
  };
}

function hubTransport(hub: DemoHub): DemoTransport {
  return async (op, payload) => {
    const res = await hub.fetch(new Request(`https://demo/${op}`, { method: 'POST', body: JSON.stringify(payload) }));
    return res.json();
  };
}

async function openSession(hub: DemoHub) {
  const res = await hub.fetch(new Request('https://demo/session', { method: 'POST' }));
  return (await res.json()) as Record<string, any>;
}

afterEach(() => { vi.useRealTimers(); });

// ── SQL engine ───────────────────────────────────────────────────────────────

describe('demo SQL engine', () => {
  it('splits scripts on top-level semicolons only', () => {
    const parts = splitSqlStatements(`
      -- comment; with a semicolon
      CREATE TABLE a (x TEXT DEFAULT 'a;b');
      /* block; comment */
      INSERT INTO a VALUES ("q;q");
      CREATE TRIGGER t AFTER INSERT ON a BEGIN
        UPDATE a SET x = 'y;' WHERE x = 'z';
        DELETE FROM a WHERE x = 'w';
      END;
      SELECT 1
    `);
    expect(parts).toHaveLength(4);
    expect(parts[2]).toMatch(/^CREATE TRIGGER[\s\S]*END$/);
    expect(parts[3]).toBe('SELECT 1');
  });

  it('reports D1-style changes / last_row_id and keeps reads cheap', () => {
    const b = sqliteBackend();
    runStatement(b, 'CREATE TABLE p (id INTEGER PRIMARY KEY, name TEXT, img BLOB)');
    const ins = runStatement(b, 'INSERT INTO p (name, img) VALUES (?, ?)', ['Marbre', new Uint8Array([1, 2, 3])]);
    expect(ins.meta.changes).toBe(1);
    expect(ins.meta.last_row_id).toBe(1);
    const sel = runStatement(b, 'SELECT id, name, img FROM p WHERE name = ?', ['Marbre']);
    expect(sel.columns).toEqual(['id', 'name', 'img']);
    expect(sel.meta.changes).toBe(0);
    expect(new Uint8Array(sel.rows[0][2] as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('runs a batch atomically', () => {
    const b = sqliteBackend();
    runStatement(b, 'CREATE TABLE u (k TEXT PRIMARY KEY)');
    expect(() => runBatch(b, [
      { sql: 'INSERT INTO u VALUES (?)', params: ['a'] },
      { sql: 'INSERT INTO u VALUES (?)', params: ['a'] },
    ])).toThrow();
    expect(runStatement(b, 'SELECT COUNT(*) FROM u').rows[0][0]).toBe(0);
  });

  it('applies every bundled migration on an empty database', () => {
    expect(DEMO_MIGRATIONS.length).toBeGreaterThan(10);
    expect(DEMO_MIGRATIONS[0].name).toMatch(/^0000/);
    const b = sqliteBackend();
    const errors = applyDemoMigrations(b);
    // Tolerant mode: a statement that does not apply (e.g. a column added
    // twice) never stops the rest of the schema.
    expect(errors).toEqual([]);
    const tables = execOn(b.db, "SELECT name FROM sqlite_master WHERE type='table'", []).rows.flat();
    for (const t of ['products', 'invoices', 'invoice_items', 'clients', 'company_settings', 'stock_movements']) {
      expect(tables).toContain(t);
    }
  });

  it('tolerant execScript keeps going after a failing statement', () => {
    const b = sqliteBackend();
    // « already exists » is expected when migrations overlap and is not even reported.
    const r = execScript(b, 'CREATE TABLE a (x); CREATE TABLE a (x); INSERT INTO nope VALUES (1); CREATE TABLE b (y);', { tolerant: true });
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/nope/);
    expect(r.count).toBe(2);
    expect(() => execScript(b, 'INSERT INTO nope VALUES (1)')).toThrow();
    expect(execOn(b.db, "SELECT COUNT(*) FROM sqlite_master WHERE name = 'b'", []).rows[0][0]).toBe(1);
  });
});

// ── Policy ───────────────────────────────────────────────────────────────────

describe('demo policy (15-minute sliding idle reset)', () => {
  const t0 = Date.UTC(2026, 9, 20, 9, 0, 0);
  const meta = (over: Partial<DemoMeta> = {}): DemoMeta => ({
    started_at: t0, expires_at: t0 + DEMO_IDLE_MS, gen: 1, seeded: true, ...over,
  });

  it('resumes before the idle deadline and allows a fresh generation immediately after it', () => {
    expect(DEMO_IDLE_MINUTES).toBe(15);
    expect(DEMO_NETWORK_WINDOW_HOURS).toBe(24);
    expect(decideDemoSession(null, t0)).toEqual({ action: 'new' });
    expect(decideDemoSession(meta(), t0 + 5 * 60_000)).toEqual({ action: 'active' });
    expect(decideDemoSession(meta(), t0 + DEMO_IDLE_MS)).toEqual({ action: 'new' });
    expect(decideDemoSession(meta({ wiped: true }), t0 + 60_000)).toEqual({ action: 'new' });
  });

  it('formats the waiting time', () => {
    expect(formatWait(30_000)).toBe('1 min');
    expect(formatWait(25 * 60_000)).toBe('25 min');
    expect(formatWait(3 * 3_600_000 + 5 * 60_000)).toBe('3 h 05');
    expect(formatWait(2 * 3_600_000)).toBe('2 h');
  });
});

// ── Seed ─────────────────────────────────────────────────────────────────────

describe('demo seed', () => {
  it('is deterministic for a given clock', () => {
    const now = Date.UTC(2026, 9, 20, 12);
    expect(buildDemoSeed(now)).toEqual(buildDemoSeed(now));
    expect(buildEmployeeSeed(now).length).toBeGreaterThan(8);
    expect(buildSnapshotSeed(now).length).toBeGreaterThan(20);
  });

  it('keeps stock movements chained and never negative, with refunds, bills and expenses', () => {
    const m = buildDemoModel(Date.UTC(2026, 10, 25, 12));
    const moves = m.stmts.filter((st) => st.sql.includes('INSERT INTO stock_movements'));
    const last: Record<number, number> = {};
    let negative = 0;
    let broken = 0;
    for (const st of moves) {
      const [pid, , , prev, next] = st.params as number[];
      if (prev < 0 || next < 0) negative++;
      if (last[pid] !== undefined && Math.abs(last[pid] - prev) > 1e-6) broken++;
      last[pid] = next;
    }
    expect(moves.length).toBeGreaterThan(100);
    expect(negative).toBe(0);
    expect(broken).toBe(0);
    const invoices = m.stmts.filter((st) => st.sql.includes('INSERT INTO invoices'));
    expect(invoices.filter((st) => st.sql.includes('remboursement')).length).toBeGreaterThanOrEqual(3);
    expect(m.stmts.filter((st) => st.sql.includes('INSERT INTO bills')).length).toBeGreaterThanOrEqual(10);
    expect(m.stmts.filter((st) => st.sql.includes('INSERT INTO expenses')).length).toBeGreaterThan(30);
    const kpi = m.daily.at(-1)!.values;
    expect(kpi.low_stock).toBeGreaterThan(0);
    expect(kpi.payables).toBeGreaterThan(0);
  });
});

// ── Durable Object + D1 proxy, end to end ────────────────────────────────────

describe('DemoHub sandbox', () => {
  it('migrates, seeds and serves D1-shaped queries', async () => {
    const fake = fakeState();
    const hub = new DemoHub(fake.state, {});
    const s = await openSession(hub);
    expect(s).toMatchObject({ ok: true, state: 'new', gen: 1 });
    expect(fake.alarm()).toBe(s.expires_at);

    const db = new DemoD1(hubTransport(hub), 'demo:test:1') as unknown as D1Database;
    await seedDemoData(db, Date.now());

    const company = await db.prepare('SELECT company_name FROM company_settings WHERE id = 1').first<string>('company_name');
    expect(company).toBe(DEMO_COMPANY.company_name);
    const count = await db.prepare('SELECT COUNT(*) AS n FROM products').first<number>('n');
    expect(count).toBe(24);

    const ins = await db.prepare('INSERT INTO products (name, sku, stock_quantity, price) VALUES (?, ?, ?, ?)')
      .bind('Produit test démo', 'TST-900', 3, 99.5).run();
    expect(ins.meta.changes).toBe(1);
    expect(ins.meta.last_row_id).toBe(25);

    const [a, b] = await db.batch([
      db.prepare('SELECT name FROM products WHERE sku = ?').bind('TST-900'),
      db.prepare('UPDATE products SET stock_quantity = stock_quantity + 1 WHERE sku = ?').bind('TST-900'),
    ]);
    expect(a.results[0]).toEqual({ name: 'Produit test démo' });
    expect(b.meta.changes).toBe(1);

    const raw = await db.prepare('SELECT sku, stock_quantity FROM products WHERE sku = ?').bind('TST-900').raw({ columnNames: true });
    expect(raw).toEqual([['sku', 'stock_quantity'], ['TST-900', 4]]);

    await expect(db.prepare('SELECT * FROM no_such_table').all()).rejects.toThrow(/no_such_table/);
  });

  it('slides the 15-minute alarm on database activity, wipes on idle, and immediately starts a fresh generation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.UTC(2026, 9, 20, 9, 0, 0);
    vi.setSystemTime(t0);
    const fake = fakeState();
    const hub = new DemoHub(fake.state, {});
    await openSession(hub);
    expect(fake.alarm()).toBe(t0 + DEMO_IDLE_MS);
    const db = new DemoD1(hubTransport(hub), 'k') as unknown as D1Database;
    await db.exec('CREATE TABLE notes (t TEXT); INSERT INTO notes VALUES (\'hello\');');

    vi.setSystemTime(t0 + 10 * 60_000);
    expect(await db.prepare('SELECT t FROM notes').first('t')).toBe('hello');
    expect(fake.alarm()).toBe(t0 + 25 * 60_000);
    const touched = await hub.fetch(new Request('https://demo/query', { method: 'POST', headers: { 'X-Demo-Generation': '1' }, body: JSON.stringify({ sql: 'SELECT 1' }) }));
    expect(touched.headers.get('X-Demo-Expires-At')).toBe(String(t0 + 25 * 60_000));
    expect(await openSession(hub)).toMatchObject({ state: 'active', gen: 1, expires_at: t0 + 25 * 60_000 });

    // No work after the session resume means the alarm wipes the database at
    // the refreshed idle deadline.
    vi.setSystemTime(t0 + 25 * 60_000 + 1);
    await expect(db.prepare('SELECT t FROM notes').first()).rejects.toBeInstanceOf(DemoExpiredError);
    await hub.alarm();
    expect(fake.tables()).not.toContain('notes');

    const again = await openSession(hub);
    expect(again).toMatchObject({ ok: true, state: 'new', gen: 2 });
    expect(fake.alarm()).toBe(t0 + 25 * 60_000 + 1 + DEMO_IDLE_MS);
    expect(fake.tables()).toContain('products');
    expect(fake.tables()).not.toContain('notes');
  });

  it('clamps an in-flight legacy one-hour alarm to the new idle deadline on resume', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.UTC(2026, 9, 20, 9, 0, 0);
    vi.setSystemTime(t0);
    const fake = fakeState();
    await fake.state.storage.put('demo:meta', { started_at: t0, expires_at: t0 + 60 * 60_000, gen: 4, seeded: true });
    await fake.state.storage.setAlarm(t0 + 60 * 60_000);
    const hub = new DemoHub(fake.state, {});

    vi.setSystemTime(t0 + 5 * 60_000);
    expect(await openSession(hub)).toMatchObject({ state: 'active', gen: 4, expires_at: t0 + 20 * 60_000 });
    expect(fake.alarm()).toBe(t0 + 20 * 60_000);
  });

  it('runs the full seed/warm-up before each immediate post-idle login', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.UTC(2026, 9, 20, 9, 0, 0);
    vi.setSystemTime(t0);
    const fake = fakeState();
    const hub = new DemoHub(fake.state, {});
    const env = { JWT_SECRET: 'demo-test', DEMO_HUB: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async (input: RequestInfo | URL, init?: RequestInit) => hub.fetch(input instanceof Request ? input : new Request(input, init)) }),
    } } as any;
    const login = () => handleDemoRequest(
      new Request('https://localhost/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'test', password: 'test', fingerprint: 'same-device' }) }),
      env,
      {} as any,
      async (_req, demoEnv) => {
        const count = await demoEnv.DB.prepare('SELECT COUNT(*) AS n FROM products').first<number>('n');
        return Response.json({ success: true, token: 'inner-token', seeded_products: count });
      },
      async () => ({ ok: true }),
    );

    const first = await login();
    expect(first?.status).toBe(200);
    expect(await first!.json()).toMatchObject({ seeded_products: 24, demo: { state: 'new', minutes: DEMO_IDLE_MINUTES } });
    expect((await fake.state.storage.get<{ gen: number; seeded: boolean }>('demo:meta'))).toMatchObject({ gen: 1, seeded: true });

    vi.setSystemTime(t0 + DEMO_IDLE_MS + 1);
    await hub.alarm();
    expect(fake.tables()).not.toContain('products');
    const restarted = await login();
    expect(restarted?.status).toBe(200);
    expect(await restarted!.json()).toMatchObject({ seeded_products: 24, demo: { state: 'new', minutes: DEMO_IDLE_MINUTES, started_at: t0 + DEMO_IDLE_MS + 1 } });
    expect((await fake.state.storage.get<{ gen: number; seeded: boolean }>('demo:meta'))).toMatchObject({ gen: 2, seeded: true });
  });

  it('caps new sandboxes per network per day', async () => {
    const hub = new DemoHub(fakeState().state, {});
    const hit = async () => (await (await hub.fetch(new Request('https://demo/ip-quota', { method: 'POST', body: JSON.stringify({ max: 2 }) }))).json()) as { ok: boolean };
    expect((await hit()).ok).toBe(true);
    expect((await hit()).ok).toBe(true);
    expect((await hit()).ok).toBe(false);
  });

  it('works through the plain durable backend helper too', () => {
    const fake = fakeState();
    const b = durableSqlBackend(fake.state);
    runStatement(b, 'CREATE TABLE z (v INTEGER)');
    runBatch(b, [{ sql: 'INSERT INTO z VALUES (?)', params: [true] }]);
    expect(runStatement(b, 'SELECT v FROM z').rows).toEqual([[1]]);
  });
});

// ── Gateway tokens ───────────────────────────────────────────────────────────

describe('demo tokens', () => {
  const env = { JWT_SECRET: 'unit-secret' } as never;
  const claims = { fp: 'a'.repeat(32), gen: 3, exp: 1_795_000_000_000 };

  it('round-trips and rejects tampering', async () => {
    const tok = await wrapDemoToken(env, claims, 'c3RvY2stYXV0aC12Mnx0ZXN0');
    expect(tok.startsWith(DEMO_TOKEN_PREFIX)).toBe(true);
    expect(await unwrapDemoToken(env, tok)).toEqual({ claims, inner: 'c3RvY2stYXV0aC12Mnx0ZXN0' });
    expect(await unwrapDemoToken(env, tok.replace('.3.', '.4.'))).toBeNull();
    expect(await unwrapDemoToken({ JWT_SECRET: 'other' } as never, tok)).toBeNull();
    expect(await unwrapDemoToken(env, 'c3RvY2stYXV0aC12Mnx0ZXN0')).toBeNull();
  });

  it('re-wraps refreshed session tokens returned by the app', async () => {
    const res = new Response(JSON.stringify({ success: true, data: { token: 'c3RvY2stYXV0aC12Mnxu', username: 'test' } }), {
      headers: { 'Content-Type': 'application/json' },
    });
    const out = (await (await rewrapTokens(env, claims, res)).json()) as { data: { token: string } };
    expect(out.data.token.startsWith(DEMO_TOKEN_PREFIX)).toBe(true);
    expect((await unwrapDemoToken(env, out.data.token))?.inner).toBe('c3RvY2stYXV0aC12Mnxu');
  });

  it('wraps report tickets (rt) so a new tab reaches the sandbox, and relinks them in HTML', async () => {
    const res = new Response(JSON.stringify({ success: true, data: { rt: 'inner-ticket-123' } }), {
      headers: { 'Content-Type': 'application/json' },
    });
    const out = (await (await rewrapTokens(env, claims, res)).json()) as { data: { rt: string } };
    expect(out.data.rt.startsWith(DEMO_TOKEN_PREFIX)).toBe(true);
    expect((await unwrapDemoToken(env, out.data.rt))?.inner).toBe('inner-ticket-123');

    const html = new Response('<a href="/api/reports/x?rt=inner-ticket-123">PDF</a>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    const relinked = await (await relinkTicket(html, 'inner-ticket-123', out.data.rt)).text();
    expect(relinked).toBe(`<a href="/api/reports/x?rt=${encodeURIComponent(out.data.rt)}">PDF</a>`);
    const json = new Response('{"rt":"inner-ticket-123"}', { headers: { 'Content-Type': 'application/json' } });
    expect(await (await relinkTicket(json, 'inner-ticket-123', out.data.rt)).text()).toContain('inner-ticket-123');
  });
});

// ── Cache isolation ──────────────────────────────────────────────────────────

describe('data scope isolation', () => {
  it('prefixes keys only inside a demo scope', () => {
    expect(currentDataScope()).toBe('');
    expect(scopedKey('dash')).toBe('dash');
    expect(inDemoScope()).toBe(false);
    runInDataScope('demo:fp:1', () => {
      expect(scopedKey('dash')).toBe('demo:fp:1|dash');
      expect(inDemoScope()).toBe(true);
    });
  });

  it('keeps schema memos and refresh limits apart per scope', async () => {
    const calls: string[] = [];
    const key = `demo-test-${Math.random()}`;
    await schemaOnce(key, async () => { calls.push('prod'); });
    await schemaOnce(key, async () => { calls.push('prod-again'); });
    await runInDataScope('demo:x:1', () => schemaOnce(key, async () => { calls.push('demo'); }));
    expect(calls).toEqual(['prod', 'demo']);

    const bucket = `refresh-${Math.random()}`;
    expect(checkRefreshLimit(bucket, 1).ok).toBe(true);
    expect(checkRefreshLimit(bucket, 1).ok).toBe(false);
    expect(runInDataScope('demo:x:1', () => checkRefreshLimit(bucket, 1)).ok).toBe(true);
  });
});

describe('per-network demo cap', () => {
  it('is skipped only on a developer machine (every device shares its IP there)', () => {
    for (const h of ['http://localhost:5173', 'http://127.0.0.1:8787', 'http://192.168.1.20:5173', 'http://10.0.2.2:8787', 'http://172.20.0.5', 'http://app.localhost']) {
      expect(isDevMachineHost(new URL(h))).toBe(true);
    }
    for (const h of ['https://atlas.example.com', 'https://5173-abc.e2b.app', 'https://172.32.0.1', 'https://my-app.workers.dev']) {
      expect(isDevMachineHost(new URL(h))).toBe(false);
    }
  });
});

describe('demo off-limits actions', () => {
  it('answers backup / restore with a clear demo message, lets everything else through', async () => {
    const r = demoOffLimitsResponse('/api/admin/backup-now', 'POST');
    expect(r?.status).toBe(403);
    expect(await r!.json()).toMatchObject({ code: 'DEMO_DISABLED' });
    expect(demoOffLimitsResponse('/api/admin/backups/restore', 'post')?.status).toBe(403);
    expect(demoOffLimitsResponse('/api/admin/backups', 'GET')).toBeNull();
    expect(demoOffLimitsResponse('/api/products', 'POST')).toBeNull();
  });
});


describe('demo AI isolation', () => {
  it('uses only a dedicated key on assistant routes and enforces fail-closed budgets', async () => {
    const calls: string[] = [];
    const ns = {
      idFromName: (name: string) => name,
      get: (name: string) => ({ fetch: async () => { calls.push(name); return Response.json({ ok: true }); } }),
    };
    const env = { GROQ_API_KEY: 'production-secret', DEMO_GROQ_API_KEY: 'demo-secret', DEMO_HUB: ns } as any;
    const sandbox = {} as any;
    expect(await configureDemoAi(env, sandbox, 'fingerprint:1', new Request('https://example.com/api/assist/chat', { method: 'POST' }))).toBeNull();
    expect(sandbox.GROQ_API_KEY).toBe('demo-secret');
    expect(calls).toEqual(['demo-ai-session:fingerprint:1', 'demo-ai-global']);
    const other = {} as any;
    await configureDemoAi(env, other, 'x', new Request('https://example.com/api/issues', { method: 'POST' }));
    expect(other.GROQ_API_KEY).toBeUndefined();
    const noDemo = {} as any;
    await configureDemoAi({ GROQ_API_KEY: 'production-secret', DEMO_HUB: ns } as any, noDemo, 'x', new Request('https://example.com/api/assist/chat', { method: 'POST' }));
    expect(noDemo.GROQ_API_KEY).toBe('production-secret');
    const unavailable = {} as any;
    const denied = await configureDemoAi({ DEMO_GROQ_API_KEY: 'demo-secret' } as any, unavailable, 'x', new Request('https://example.com/api/assist/chat', { method: 'POST' }));
    expect(denied?.status).toBe(429);
    expect(await denied?.json()).toMatchObject({ code: 'DEMO_AI_QUOTA', resets_at: expect.any(String) });
    expect(unavailable.GROQ_API_KEY).toBeUndefined();
  });
});


describe('authoritative demo countdown', () => {
  it('reads the matching generation and current deadline even when the signed login-time deadline is stale', async () => {
    const loginExp = Date.now() - 2 * DEMO_IDLE_MS;
    const exp = Date.now() + 60000;
    const env = { JWT_SECRET: 'test-only', DEMO_HUB: { idFromName: (name: string) => name, get: () => ({ fetch: async (_input: string, init: RequestInit) => {
      expect(new Headers(init.headers).get('X-Demo-Generation')).toBe('2');
      return Response.json({ ok: true, server_now: exp - 45000, expires_at: exp });
    } }) } } as any;
    const token = await wrapDemoToken(env, { fp: 'a'.repeat(32), gen: 2, exp: loginExp }, 'inner');
    const req = new Request('https://example.test/api/demo/session', { headers: { Authorization: `Bearer ${token}` } });
    const response = await handleDemoRequest(req, env, {} as any, () => { throw new Error('must not dispatch app'); }, async () => ({ ok: true }));
    expect(response?.status).toBe(200);
    expect(await response?.json()).toMatchObject({ data: { expires_at: exp, server_now: exp - 45000, idle_minutes: DEMO_IDLE_MINUTES } });
    env.DEMO_HUB.get = () => ({ fetch: async () => Response.json({ ok: false, expired: true }) });
    expect((await handleDemoRequest(req, env, {} as any, () => new Response(), async () => ({ ok: true })))?.status).toBe(401);
  });
});

describe('Android demo login compatibility', () => {
  it.each([['android', true], ['native', true], ['web', false], ['', false]])('applies the intended demo Turnstile policy for client %s', async (client, native) => {
    const request = new Request('https://example.test/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'test', password: 'test', fingerprint: 'demo-test', client }),
    });
    const verify = vi.fn(async () => ({ ok: false, error: 'verification required' }));
    const response = await handleDemoRequest(request, {} as any, {} as any, () => { throw new Error('must not dispatch'); }, verify);
    expect(response?.status).toBe(403);
    expect(verify).toHaveBeenCalledWith(expect.anything(), '', expect.any(String), native);
  });
});

describe('demo request production D1 isolation', () => {
  it('rejects a real database binding even if a future caller passes it by mistake', async () => {
    const production = { prepare: vi.fn() } as unknown as D1Database;
    await expect(buildDemoEnv({ DB: production } as any, production, 'test')).rejects.toThrow('DEMO_ISOLATION_INVALID');
  });

  it('routes wrapped requests to sandbox SQLite, not either production binding', async () => {
    const prod = { prepare: vi.fn(() => { throw new Error('production D1 must not be touched'); }) };
    const refreshedExpiresAt = Date.now() + 15 * 60_000;
    const demoSql = vi.fn(async (req: Request | string) => {
      expect(String(req)).toContain('/query');
      return Response.json({ ok: true, result: { columns: ['value'], rows: [[7]], meta: {} } }, { headers: { 'X-Demo-Expires-At': String(refreshedExpiresAt) } });
    });
    const env = {
      JWT_SECRET: 'test-secret', DB: prod, DB_TARGET: prod, DB_SOURCE: prod,
      JOURNAL_AUDIT_SHADOW: '1', JOURNAL_ARCHIVE: { put: vi.fn() },
      DEMO_HUB: { idFromName: (name: string) => name, get: () => ({ fetch: demoSql }) },
    } as any;
    const exp = Date.now() + 60000;
    const token = await wrapDemoToken(env, { fp: 'b'.repeat(32), gen: 1, exp }, 'inner');
    const req = new Request('https://example.test/api/products', { headers: { Authorization: `Bearer ${token}` } });
    const response = await handleDemoRequest(req, env, {} as any, async (_req, isolated) => {
      expect(isolated.ATLAS_DEMO).toBe('1');
      expect(isolated.DB).not.toBe(prod);
      expect(isolated.DB_TARGET).toBeUndefined();
      expect((isolated as any).DB_SOURCE).toBeUndefined();
      expect(isolated.JOURNAL_ARCHIVE).toBeUndefined();
      expect(isolated.JOURNAL_AUDIT_SHADOW).toBeUndefined();
      expect(await isolated.DB.prepare('SELECT 7 AS value').first()).toEqual({ value: 7 });
      return Response.json({ success: true });
    }, async () => ({ ok: true }));
    expect(response?.status).toBe(200);
    expect(response?.headers.get('X-Atlas-Demo-Expires-At')).toBe(String(refreshedExpiresAt));
    expect(demoSql).toHaveBeenCalledOnce();
    expect(prod.prepare).not.toHaveBeenCalled();
  });
});

it('derives a separate non-public chat encryption key per sandbox generation', async () => {
  const db = new DemoD1(async () => ({ ok: false }), 'key-test');
  const env = { JWT_SECRET: 'private-master', ADMIN_PASSWORD: 'other', AGENT_CHAT_SECRET: 'prod-chat' } as any;
  const first = await buildDemoEnv(env, db as any, 'fp:1');
  const same = await buildDemoEnv(env, db as any, 'fp:1');
  const other = await buildDemoEnv(env, db as any, 'fp:2');
  expect((first as any).AGENT_CHAT_SECRET).toBe((same as any).AGENT_CHAT_SECRET);
  expect((first as any).AGENT_CHAT_SECRET).not.toBe((other as any).AGENT_CHAT_SECRET);
  expect((first as any).AGENT_CHAT_SECRET).not.toBe(env.AGENT_CHAT_SECRET);
  expect((await buildDemoEnv({} as any, db as any, 'fp:1') as any).AGENT_CHAT_SECRET).toBeUndefined();
});

it('restarts the same device after idle expiry while enforcing both daily network caps', async () => {
  const calls: string[] = [];
  const now = Date.now();
  const env = { DEMO_HUB: { idFromName: (name: string) => name, get: (name: string) => ({ fetch: async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(String(init?.body || '{}')) as { max?: number };
    calls.push(`${name}:${path}`);
    if (name.startsWith('demo-login-ip:')) { expect(body.max).toBe(120); return Response.json({ ok: true, count: 7 }); }
    if (name.startsWith('demo:') && path === '/status') return Response.json({ ok: true, meta: { started_at: now - DEMO_IDLE_MS - 1, expires_at: now - 1, gen: 1, seeded: true } });
    if (name.startsWith('demo-ip:')) { expect(body.max).toBe(8); return Response.json({ ok: true, count: 2 }); }
    if (name.startsWith('demo:') && path === '/session') return Response.json({ ok: true, state: 'new', started_at: now, expires_at: now + DEMO_IDLE_MS, gen: 2, seeded: true });
    throw new Error('unexpected request');
  } }) } } as any;
  const req = new Request('https://example.com/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.1' }, body: JSON.stringify({ username: 'test', password: 'test', fingerprint: 'abc', client: 'android' }) });
  const response = await handleDemoRequest(req, env, {} as any, async () => Response.json({ success: true, token: 'inner' }), async () => ({ ok: true }));
  expect(response?.status).toBe(200);
  expect(calls).toContainEqual(expect.stringMatching(/^demo-login-ip:.*\/ip-quota$/));
  expect(calls).toContainEqual(expect.stringMatching(/^demo-ip:.*\/ip-quota$/));
  expect(calls).toContainEqual(expect.stringMatching(/^demo:.*\/session$/));
  const body: any = await response!.json();
  expect(body.demo).toMatchObject({ state: 'new', minutes: DEMO_IDLE_MINUTES, window_hours: DEMO_NETWORK_WINDOW_HOURS, expires_at: now + DEMO_IDLE_MS });
  expect(body.token).toMatch(/^atlasdemo\./);
});

it('keeps the 120-per-day demo login cap separate from the 8-new-sandbox cap', async () => {
  const calls: string[] = [];
  const env = { DEMO_HUB: { idFromName: (name: string) => name, get: (name: string) => ({ fetch: async (url: string) => {
    calls.push(`${name}:${new URL(url).pathname}`);
    if (name.startsWith('demo-login-ip:')) return Response.json({ ok: false, count: 120 });
    throw new Error('a login denied by the login cap must not touch the device or sandbox quota');
  } }) } } as any;
  const req = new Request('https://example.com/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.1' }, body: JSON.stringify({ username: 'test', password: 'test', fingerprint: 'abc', client: 'android' }) });
  const response = await handleDemoRequest(req, env, {} as any, vi.fn() as any, async () => ({ ok: true }));
  expect(response?.status).toBe(429);
  expect(await response!.json()).toMatchObject({ code: 'DEMO_QUOTA', quota_scope: 'network_login', retry_at: expect.any(Number) });
  expect(calls).toHaveLength(1);
});

it('blocks a same-device restart at the network new-sandbox cap until the next UTC day', async () => {
  const now = Date.now();
  const env = { DEMO_HUB: { idFromName: (name: string) => name, get: (name: string) => ({ fetch: async (url: string, init?: RequestInit) => {
    if (name.startsWith('demo-login-ip:')) { expect(JSON.parse(String(init?.body || '{}')).max).toBe(120); return Response.json({ ok: true }); }
    if (name.startsWith('demo:') && new URL(url).pathname === '/status') return Response.json({ ok: true, meta: { started_at: now - DEMO_IDLE_MS - 60_000, expires_at: now - 1, gen: 1, seeded: true } });
    if (name.startsWith('demo-ip:')) { expect(JSON.parse(String(init?.body || '{}')).max).toBe(8); return Response.json({ ok: false }); }
    throw new Error('unexpected request');
  } }) } } as any;
  const req = new Request('https://example.com/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'test', password: 'test', fingerprint: 'same-device', client: 'android' }) });
  const response = await handleDemoRequest(req, env, {} as any, vi.fn() as any, async () => ({ ok: true }));
  expect(response?.status).toBe(429);
  const body: any = await response!.json();
  expect(body).toMatchObject({ code: 'DEMO_QUOTA', quota_scope: 'network_new_session', retry_at: expect.any(Number) });
  expect(new Date(body.retry_at).getUTCHours()).toBe(0);
});

it('keeps demo objects isolated, conditional and erased with the sandbox', async () => {
  const { demoBucket } = await import('../lib/demo/demoBucket');
  vi.useFakeTimers({ toFake: ['Date'] });
  const t = Date.UTC(2026, 9, 20);
  vi.setSystemTime(t);
  const a = fakeState(), b = fakeState();
  const hubA = new DemoHub(a.state, {}), hubB = new DemoHub(b.state, {});
  await openSession(hubA); await openSession(hubB);
  const bucketA = demoBucket(new DemoD1(hubTransport(hubA), 'a') as unknown as D1Database);
  const bucketB = demoBucket(new DemoD1(hubTransport(hubB), 'b') as unknown as D1Database);
  const first = await bucketA.put('agent/test/thread', 'private', { onlyIf: new Headers({ 'If-None-Match': '*' }) });
  expect(first?.etag).toBeTruthy();
  expect(await bucketB.get('agent/test/thread')).toBeNull();
  expect(await (await bucketA.get('agent/test/thread'))?.text()).toBe('private');
  expect(await bucketA.put('agent/test/thread', 'overwrite', { onlyIf: new Headers({ 'If-None-Match': '*' }) })).toBeNull();
  expect(await bucketA.put('agent/test/thread', 'overwrite', { onlyIf: { etagMatches: 'wrong' } })).toBeNull();
  expect(await bucketA.put('agent/test/thread', 'next', { onlyIf: { etagMatches: first!.etag } })).toBeTruthy();
  expect((await bucketA.list({ prefix: 'agent/' })).objects).toHaveLength(1);
  vi.setSystemTime(t + DEMO_IDLE_MS + 1);
  await expect(bucketA.put('late', 'write')).rejects.toBeInstanceOf(DemoExpiredError);
  await hubA.alarm();
  expect(a.tables()).not.toContain('demo_objects');
});

it('sweeps only old, well-formed legacy demo R2 objects and retries failed pages', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const now = Date.UTC(2026, 9, 20); vi.setSystemTime(now);
  const valid = `demo/${'a'.repeat(32)}:1/agent/test/one.agent`;
  const recent = `demo/${'b'.repeat(32)}:1/agent/test/two.agent`;
  const deleted: string[] = [];
  let fails = true;
  const bucket = {
    list: async () => ({ objects: [
      { key: valid, uploaded: new Date(now - 3 * DEMO_LEGACY_R2_RETENTION_MS) },
      { key: recent, uploaded: new Date(now - 1000) },
      { key: 'demo/not-a-sandbox/private', uploaded: new Date(0) },
      { key: 'agent/prod', uploaded: new Date(0) },
    ], truncated: false }),
    delete: async (keys: string[]) => { if (fails) throw new Error('offline'); deleted.push(...keys); },
  } as unknown as R2Bucket;
  const hub = new DemoHub(fakeState().state, { IMAGES: bucket });
  const run = () => hub.fetch(new Request('https://demo/legacy-r2-cleanup', { method: 'POST' }));
  await expect(run()).rejects.toThrow('offline');
  fails = false;
  expect((await run()).ok).toBe(true);
  expect(deleted).toEqual([valid]);
});

it('does not write an empty cleanup cursor on every scheduled sweep', async () => {
  const fake = fakeState();
  const put = vi.spyOn(fake.state.storage, 'put');
  const del = vi.spyOn(fake.state.storage, 'delete');
  const bucket = { list: async () => ({ objects: [], truncated: false }), delete: async () => {} } as unknown as R2Bucket;
  const hub = new DemoHub(fake.state, { IMAGES: bucket });
  const run = () => hub.fetch(new Request('https://demo/legacy-r2-cleanup', { method: 'POST' }));

  expect((await run()).ok).toBe(true);
  expect((await run()).ok).toBe(true);
  expect(put).not.toHaveBeenCalled();
  expect(del).not.toHaveBeenCalled();
});

it('does not rewrite the cleanup cursor when an R2 sweep returns the same page', async () => {
  const fake = fakeState();
  await fake.state.storage.put('legacy-r2-cursor', 'same-page');
  const put = vi.spyOn(fake.state.storage, 'put');
  const bucket = { list: async () => ({ objects: [], truncated: true, cursor: 'same-page' }), delete: async () => {} } as unknown as R2Bucket;
  const hub = new DemoHub(fake.state, { IMAGES: bucket });
  const run = () => hub.fetch(new Request('https://demo/legacy-r2-cleanup', { method: 'POST' }));

  expect((await run()).ok).toBe(true);
  expect((await run()).ok).toBe(true);
  expect(put).not.toHaveBeenCalled();
});

it('rejects stale generation writes even after a new sandbox starts', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const start = Date.UTC(2026, 9, 20); vi.setSystemTime(start);
  const hub = new DemoHub(fakeState().state, {});
  await openSession(hub);
  vi.setSystemTime(start + DEMO_IDLE_MS + 1);
  await openSession(hub);
  const response = await hub.fetch(new Request('https://demo/query', { method: 'POST', headers: { 'X-Demo-Generation': '1' }, body: JSON.stringify({ sql: 'CREATE TABLE stale (v TEXT)' }) }));
  expect(response.status).toBe(410);
});

it('streams Groq demo replies without storing conversations in R2', async () => {
  const { Hono } = await import('hono');
  const { registerAssistRoutes } = await import('../routes/assist');
  const fake = fakeState();
  const hub = new DemoHub(fake.state, {});
  await openSession(hub);
  const db = new DemoD1(hubTransport(hub), 'fp:1');
  const demo: any = await buildDemoEnv({ JWT_SECRET: 'private-key' } as any, db as any, 'fp:1');
  demo.GROQ_API_KEY = 'test-key';
  vi.stubGlobal('fetch', vi.fn(async () => new Response('data: {"choices":[{"delta":{"content":"Réponse démo"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })));
  const app = new Hono<any>();
  registerAssistRoutes(app, { sessionUserFromHeader: () => ({ username: 'test', role: 'owner' }), clientIp: () => '127.0.0.1', writeAudit: async () => {} } as any);
  const response = await app.request('/api/assist/chat/stream', { method: 'POST', headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'test', user_message: 'test', thread_id: 'demo' }) }, demo);
  const events = await response.text();
  expect(events).toContain('event: done');
  expect(events).toContain('Réponse démo');
  expect(await demo.IMAGES.get('agent-chats/v2/test/demo.conv')).toBeNull();
  vi.unstubAllGlobals();
});

describe('authenticated demo entry', () => {
  it('rejects missing, demo and invalid credentials before allocating a sandbox', async () => {
    const app = vi.fn(); const verify = vi.fn(async () => false);
    const env = {} as any, ctx = {} as ExecutionContext;
    for (const auth of ['', 'Bearer atlasdemo.fake', 'Bearer invalid']) {
      const response = await handleDemoRequest(new Request('https://example.test/api/demo/start', { method: 'POST', headers: auth ? { Authorization: auth } : {} }), env, ctx, app, async () => ({ ok: true }), verify);
      expect(response?.status).toBe(401);
    }
    expect(verify).toHaveBeenCalledTimes(1);
    expect(app).not.toHaveBeenCalled();
  });
});
