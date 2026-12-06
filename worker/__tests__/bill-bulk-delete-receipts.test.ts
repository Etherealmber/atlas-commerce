/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { registerBillsReceiptsRoutes } from '../routes/billsReceipts';

function setup() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE bills(id INTEGER PRIMARY KEY, receive_status TEXT, amount_paid REAL DEFAULT 0);
    CREATE TABLE bill_payments(id INTEGER PRIMARY KEY, bill_id INTEGER);
    CREATE TABLE bill_items(id INTEGER PRIMARY KEY, bill_id INTEGER, qty_received REAL);
    INSERT INTO bills(id, receive_status) VALUES(1, 'pending'), (2, 'matched'), (3, 'pending');
    INSERT INTO bill_items VALUES(1, 1, 0), (2, 2, 3), (3, 3, 0);`);
  let beforeBatch: (() => void) | undefined;
  const db = {
    prepare(sql: string) {
      return { args: [] as any[], bind(...args: any[]) { this.args = args; return this; },
        async first() { return sqlite.prepare(sql).get(...this.args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...this.args) }; },
        async run() { const r = sqlite.prepare(sql).run(...this.args); return { meta: { changes: Number(r.changes) } }; },
      };
    },
    async batch(stmts: any[]) {
      beforeBatch?.(); beforeBatch = undefined;
      sqlite.exec('BEGIN');
      try { const results = []; for (const stmt of stmts) results.push(await stmt.run()); sqlite.exec('COMMIT'); return results; }
      catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
  };
  const audit: any[] = [];
  let allowed = true, passwordOk = true;
  const app = new Hono<any>();
  registerBillsReceiptsRoutes(app, {
    requireBizMutator: (c: any) => allowed ? { ok: true, username: 'admin', role: 'admin' } : { ok: false, response: c.json({ success: false }, 403) },
    checkConfirmPassword: async () => passwordOk ? { ok: true } : { ok: false, error: 'wrong password', status: 403 },
    writeAudit: async (_db: any, entry: any) => { audit.push(entry); }, ensureBillPaymentsTable: async () => {},
  } as any);
  return { sqlite, db, audit, app, setAllowed: (v: boolean) => { allowed = v; }, setPassword: (v: boolean) => { passwordOk = v; }, setBeforeBatch: (fn: () => void) => { beforeBatch = fn; } };
}

describe('purchase bill bulk deletion', () => {
  it('rejects received bills atomically, including a receipt racing the batch', async () => {
    const t = setup();
    const post = (ids: unknown) => t.app.request('/api/bills/bulk-delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) }, { DB: t.db });
    t.setAllowed(false); expect((await post([1])).status).toBe(403); t.setAllowed(true);
    t.setPassword(false); expect((await post([1])).status).toBe(403); t.setPassword(true);
    expect((await post([1, '2'])).status).toBe(400);
    expect((await post(Array.from({ length: 51 }, (_, i) => i + 1))).status).toBe(400);
    const conflict = await post([1, 2]);
    expect(conflict.status).toBe(409);
    expect((await conflict.json() as any).code).toBe('BILL_HAS_RECEIPTS');
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bills').get()).toMatchObject({ n: 3 });
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bill_items').get()).toMatchObject({ n: 3 });
    t.setBeforeBatch(() => t.sqlite.exec('UPDATE bill_items SET qty_received = 1 WHERE id = 3'));
    expect((await post([1, 3])).status).toBe(409);
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bills').get()).toMatchObject({ n: 3 });
    t.sqlite.exec("INSERT INTO bill_receipt_lines(operation_id,bill_id,bill_item_id,location_id,quantity,stock_applied) VALUES('a',1,1,1,1,0)");
    const corrupt = await post([1]); expect(corrupt.status).toBe(409); expect((await corrupt.json() as any).code).toBe('BILL_HAS_RECEIPTS');
    t.sqlite.exec('DELETE FROM bill_receipt_lines');
    t.sqlite.exec('INSERT INTO bill_payments VALUES(1, 1)');
    const paid = await post([1]); expect(paid.status).toBe(409); expect((await paid.json() as any).code).toBe('BILL_HAS_PAYMENTS');
    t.sqlite.exec('DELETE FROM bill_payments');
    const success = await post([1, 1]);
    expect(success.status).toBe(200);
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bills').get()).toMatchObject({ n: 2 });
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bill_items').get()).toMatchObject({ n: 2 });
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bill_delete_assertions').get()).toMatchObject({ n: 0 });
    expect(t.audit).toEqual([expect.objectContaining({ action: 'bill.bulk_delete', detail: 'count=1' })]);
  });
});
