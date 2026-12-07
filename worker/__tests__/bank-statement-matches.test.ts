/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { registerBankStatementMatchRoutes } from '../routes/bankStatementMatches';
import { restoreFromBackupPayload } from '../routes/backups';

function setup() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE company_settings(id INTEGER PRIMARY KEY,currency TEXT);
    INSERT INTO company_settings VALUES (1, 'MAD');
    CREATE TABLE expenses(id INTEGER PRIMARY KEY, amount REAL, description TEXT, payment_method TEXT, expense_date TEXT, entry_type TEXT, created_at TEXT);
    INSERT INTO expenses VALUES (1,12.5,'A','bank','2026-01-02','expense','2026-01-01'),
      (2,12.5,'B','virement','2026-01-02','expense','2026-01-01'),
      (3,12.5,'C','cash','2026-01-02','expense','2026-01-01');`);
  let failBatchAt = -1;
  const db = {
    prepare(sql: string) { return { args: [] as any[], bind(...args: any[]) { this.args = args; return this; },
      async first() { return sqlite.prepare(sql).get(...this.args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...this.args) }; },
      async run() { const r = sqlite.prepare(sql).run(...this.args); return { meta: { changes: Number(r.changes) } }; },
    }; },
    async batch(stmts: any[]) { sqlite.exec('BEGIN'); try { const results = []; for (let i = 0; i < stmts.length; i++) { if (i === failBatchAt) throw new Error('injected failure'); results.push(await stmts[i].run()); } sqlite.exec('COMMIT'); return results; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } },
  };
  let role = 'owner', authenticated = true;
  const app = new Hono<any>();
  registerBankStatementMatchRoutes(app, { authFailReason: async () => authenticated ? 'ok' : 'invalid', clientIp: () => '',
    sessionUserFromHeader: () => ({ username: 'alice', role }), ensureExpenseTypeColumn: async () => {} });
  const call = (path: string, method = 'GET', body?: any) => app.request(path, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }, { DB: db });
  return { sqlite, db, call, setFailure: (i: number) => { failBatchAt = i; }, setRole: (v: string) => { role = v; }, setAuth: (v: boolean) => { authenticated = v; } };
}

describe('saved bank statement matches', () => {
  it('enforces finance permissions, detects duplicates and stale entries, and records match/unmatch without changing the ledger', async () => {
    const t = setup(); const hash = 'a'.repeat(64);
    const base = '/api/bank/statement-matches'; const get = () => t.call(`${base}?statement=${hash}`);
    const post = (body: any) => t.call(base, 'POST', body);
    const body = { statement_hash: hash, row_index: 0, expense_id: 1, date: '2026-01-02', cents: -1250, currency: 'MAD', operation_id: crypto.randomUUID() };
    t.setAuth(false); expect((await get()).status).toBe(401); expect((await post(body)).status).toBe(401); t.setAuth(true);
    for (const role of ['stock', 'user', 'secretaire']) { t.setRole(role); expect((await get()).status).toBe(403); expect((await post(body)).status).toBe(403); }
    t.setRole('admin');
    for (const wrong of [{ date: '2026-02-30' }, { cents: 1250 }, { currency: 'EUR' }, { expense_id: 3 }, { row_index: 500 }]) expect((await post({ ...body, ...wrong })).status).not.toBe(200);
    expect((await post(body)).status).toBe(200);
    expect((await post(body)).status).toBe(200);
    expect((await post({ ...body, operation_id: crypto.randomUUID(), row_index: 1 })).status).toBe(409);
    expect((await post({ ...body, operation_id: crypto.randomUUID(), expense_id: 2 })).status).toBe(409);
    let rows: any = ((await (await get()).json()) as any).data;
    expect(rows).toHaveLength(1); expect(rows[0].stale).toBe(0);
    t.sqlite.exec("UPDATE expenses SET description='changed' WHERE id=1");
    rows = (await (await get()).json() as any).data; expect(rows[0].stale).toBe(1);
    expect((await t.call(`${base}/${rows[0].id}`, 'DELETE')).status).toBe(200);
    expect((await post(body)).status).toBe(409);
    expect((await post({ ...body, operation_id: crypto.randomUUID() })).status).toBe(200);
    expect(t.sqlite.prepare('SELECT COUNT(*) AS n FROM expenses').get()).toMatchObject({ n: 3 });
    expect(t.sqlite.prepare('SELECT action FROM bank_statement_match_events ORDER BY id').all().map((r: any) => r.action)).toEqual(['match', 'unmatch', 'match']);
  });
  it('rolls back both the association and event on failure and accepts a safe retry', async () => {
    const t = setup(); const base = '/api/bank/statement-matches';
    const body = { statement_hash: 'b'.repeat(64), row_index: 0, expense_id: 1, date: '2026-01-02', cents: -1250, currency: 'MAD', operation_id: crypto.randomUUID() };
    t.setFailure(1);
    expect((await t.call(base, 'POST', body)).status).toBe(500);
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bank_statement_matches').get()).toMatchObject({ n: 0 });
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bank_statement_match_events').get()).toMatchObject({ n: 0 });
    t.setFailure(-1); expect((await t.call(base, 'POST', body)).status).toBe(200);
    const record: any = t.sqlite.prepare('SELECT id, created_by, description_hash FROM bank_statement_matches').get();
    expect(record.created_by).not.toBe('alice'); expect(record.description_hash).not.toBe('A');
    t.setFailure(1);
    await expect(t.call(`${base}/${record.id}`, 'DELETE')).resolves.toMatchObject({ status: 500 });
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bank_statement_matches').get()).toMatchObject({ n: 1 });
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bank_statement_match_events').get()).toMatchObject({ n: 1 });
  });

  it('restores match and audit tables into a fresh database before first use', async () => {
    const src = setup();
    const body = { statement_hash: 'c'.repeat(64), row_index: 0, expense_id: 1, date: '2026-01-02', cents: -1250, currency: 'MAD', operation_id: crypto.randomUUID() };
    expect((await src.call('/api/bank/statement-matches', 'POST', body)).status).toBe(200);
    const payload = { tables: {
      bank_statement_matches: src.sqlite.prepare('SELECT * FROM bank_statement_matches').all(),
      bank_statement_match_events: src.sqlite.prepare('SELECT * FROM bank_statement_match_events').all(),
    } };
    const dest = setup();
    await restoreFromBackupPayload(dest.db as unknown as D1Database, payload);
    expect(dest.sqlite.prepare('SELECT count(*) AS n FROM bank_statement_matches').get()).toMatchObject({ n: 1 });
    expect(dest.sqlite.prepare('SELECT count(*) AS n FROM bank_statement_match_events').get()).toMatchObject({ n: 1 });
    const result = await dest.call(`/api/bank/statement-matches?statement=${body.statement_hash}`);
    expect((await result.json() as any).data[0].stale).toBe(0);
  });

  it('accepts normalized transfer methods and still rejects cash', async () => {
    const t = setup(); t.sqlite.exec("UPDATE expenses SET payment_method=char(9)||' Transfer '||char(9) WHERE id=2");
    const body = { statement_hash: 'd'.repeat(64), row_index: 0, expense_id: 2, date: '2026-01-02', cents: -1250, currency: 'MAD', operation_id: crypto.randomUUID() };
    expect((await t.call('/api/bank/statement-matches', 'POST', body)).status).toBe(200);
    expect((await (await t.call(`/api/bank/statement-matches?statement=${body.statement_hash}`)).json() as any).data[0].stale).toBe(0);
    expect((await t.call('/api/bank/statement-matches', 'POST', { ...body, expense_id: 3, operation_id: crypto.randomUUID(), row_index: 1 })).status).toBe(409);
  });

  it('marks a match stale when its recorded payment method changes to another eligible method', async () => {
    const t = setup(); const base = '/api/bank/statement-matches';
    const body = { statement_hash: 'e'.repeat(64), row_index: 0, expense_id: 1, date: '2026-01-02', cents: -1250, currency: 'MAD', operation_id: crypto.randomUUID() };
    expect((await t.call(base, 'POST', body)).status).toBe(200);
    t.sqlite.exec("UPDATE expenses SET payment_method='transfer' WHERE id=1");
    expect((await (await t.call(`${base}?statement=${body.statement_hash}`)).json() as any).data[0].stale).toBe(1);
    t.sqlite.exec('UPDATE bank_statement_matches SET ledger_payment_method=NULL');
    expect((await (await t.call(`${base}?statement=${body.statement_hash}`)).json() as any).data[0].stale).toBe(1);
  });

  it('marks legacy matches stale rather than fabricating a saved method during migration', async () => {
    const t = setup();
    t.sqlite.exec(`CREATE TABLE bank_statement_matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT, statement_hash TEXT NOT NULL, row_index INTEGER NOT NULL,
      expense_id INTEGER NOT NULL UNIQUE, statement_date TEXT NOT NULL, cents INTEGER NOT NULL,
      currency TEXT NOT NULL, description_hash TEXT NOT NULL, ledger_created_at TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      operation_id TEXT NOT NULL UNIQUE, UNIQUE(statement_hash, row_index));
      INSERT INTO bank_statement_matches(statement_hash,row_index,expense_id,statement_date,cents,currency,description_hash,ledger_created_at,created_by,operation_id)
      VALUES('${'f'.repeat(64)}',0,1,'2026-01-02',-1250,'MAD','old','2026-01-01','x','op');`);
    const result = await t.call(`/api/bank/statement-matches?statement=${'f'.repeat(64)}`);
    expect(result.status).toBe(200);
    expect((await result.json() as any).data[0].stale).toBe(1);
    expect(t.sqlite.prepare('SELECT ledger_payment_method FROM bank_statement_matches').get()).toMatchObject({ ledger_payment_method: null });
  });

});
