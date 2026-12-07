/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { commitBillReceipt, ensureBillReceiptOperations, findBillReceiptOperation, type ReceiptLine } from '../lib/billReceiptAtomic';

function setup() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE bills(id INTEGER PRIMARY KEY, number TEXT, status TEXT, receive_status TEXT);
    CREATE TABLE bill_items(id INTEGER PRIMARY KEY, bill_id INTEGER, product_id INTEGER, quantity REAL, qty_received REAL);
    CREATE TABLE products(id INTEGER PRIMARY KEY, track_inventory INTEGER, stock_quantity REAL, updated_at TEXT);
    CREATE TABLE stock_locations(id INTEGER PRIMARY KEY, is_active INTEGER);
    CREATE TABLE stock_location_qty(location_id INTEGER, product_id INTEGER, quantity REAL, PRIMARY KEY(location_id, product_id));
    CREATE TABLE stock_location_revisions(location_id INTEGER, product_id INTEGER, revision INTEGER, updated_at TEXT, PRIMARY KEY(product_id, location_id));
    CREATE TABLE stock_movements(id INTEGER PRIMARY KEY, product_id INTEGER, type TEXT, quantity REAL, previous_quantity REAL, new_quantity REAL, reason TEXT, reference TEXT, created_by TEXT, location_id INTEGER);
    INSERT INTO bills VALUES(1, 'B1', 'draft', 'pending');
    INSERT INTO bill_items VALUES(1, 1, 7, 5, 0), (2, 1, 7, 3, 0), (3, 1, 8, 1, 0);
    INSERT INTO products VALUES(7, 1, 10, NULL), (8, 0, 0, NULL);
    INSERT INTO stock_locations VALUES(1, 1);`);
  let failAt = -1;
  const db = {
    prepare(sql: string) {
      return { args: [] as any[], bind(...args: any[]) { this.args = args; return this; },
        async first() { return sqlite.prepare(sql).get(...this.args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...this.args) }; },
        async run() { return sqlite.prepare(sql).run(...this.args); },
      };
    },
    async batch(stmts: any[]) {
      sqlite.exec('BEGIN');
      try { for (let i = 0; i < stmts.length; i++) { if (i === failAt) throw new Error('injected failure'); await stmts[i].run(); } sqlite.exec('COMMIT'); }
      catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
  } as unknown as D1Database;
  const line = (id: number, productId: number | null, quantity: number, delta: number): ReceiptLine => ({ id, productId, quantity, received: 0, delta });
  const input = { billId: '1', billNumber: 'B1', actor: 'owner', operationId: 'op-1', hash: 'hash-1', locationId: 1, lines: [line(1, 7, 5, 5), line(2, 7, 3, 3), line(3, 8, 1, 1)] };
  return { sqlite, db, input, setFailure: (v: number) => { failAt = v; } };
}

describe('atomic bill receipts', () => {
  it('commits quantities, stock, location, movements and replay record in one batch', async () => {
    const t = setup(); await ensureBillReceiptOperations(t.db);
    await commitBillReceipt(t.db, t.input);
    expect(t.sqlite.prepare('SELECT stock_quantity FROM products WHERE id=7').get()).toMatchObject({ stock_quantity: 18 });
    expect(t.sqlite.prepare('SELECT quantity FROM stock_location_qty WHERE product_id=7').get()).toMatchObject({ quantity: 18 });
    expect(t.sqlite.prepare('SELECT previous_quantity, new_quantity FROM stock_movements ORDER BY id').all()).toEqual([expect.objectContaining({ previous_quantity: 10, new_quantity: 15 }), expect.objectContaining({ previous_quantity: 15, new_quantity: 18 })]);
    expect(t.sqlite.prepare('SELECT revision FROM stock_location_revisions WHERE product_id=7').get()).toMatchObject({ revision: 2 });
    expect(t.sqlite.prepare('SELECT receive_status FROM bills WHERE id=1').get()).toMatchObject({ receive_status: 'matched' });
    expect(await findBillReceiptOperation(t.db, 'op-1')).toMatchObject({ request_hash: 'hash-1' });
    await expect(commitBillReceipt(t.db, t.input)).rejects.toThrow();
    expect(t.sqlite.prepare('SELECT stock_quantity FROM products WHERE id=7').get()).toMatchObject({ stock_quantity: 18 });
  });
  it('rolls back every write on a mid-batch failure or stale line', async () => {
    const t = setup(); await ensureBillReceiptOperations(t.db);
    const tables = ['bills', 'bill_items', 'products', 'stock_location_qty', 'stock_location_revisions', 'stock_movements', 'bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_assertions'];
    const snapshot = () => Object.fromEntries(tables.map(table => [table, t.sqlite.prepare(`SELECT * FROM ${table}`).all()]));
    const before = snapshot();
    t.setFailure(8); await expect(commitBillReceipt(t.db, t.input)).rejects.toThrow();
    expect(snapshot()).toEqual(before);
    expect(t.sqlite.prepare('SELECT qty_received FROM bill_items WHERE id=1').get()).toMatchObject({ qty_received: 0 });
    expect(t.sqlite.prepare('SELECT stock_quantity FROM products WHERE id=7').get()).toMatchObject({ stock_quantity: 10 });
    expect(t.sqlite.prepare('SELECT COUNT(*) AS n FROM stock_movements').get()).toMatchObject({ n: 0 });
    expect(await findBillReceiptOperation(t.db, 'op-1')).toBeNull();
    t.setFailure(-1); t.sqlite.exec('UPDATE bill_items SET qty_received=1 WHERE id=2');
    const beforeStale = snapshot();
    await expect(commitBillReceipt(t.db, t.input)).rejects.toThrow();
    expect(snapshot()).toEqual(beforeStale);
    expect(t.sqlite.prepare('SELECT qty_received FROM bill_items WHERE id=1').get()).toMatchObject({ qty_received: 0 });
    expect(t.sqlite.prepare('SELECT stock_quantity FROM products WHERE id=7').get()).toMatchObject({ stock_quantity: 10 });
    expect(await findBillReceiptOperation(t.db, 'op-1')).toBeNull();
  });
  it('upgrades pre-existing receipt-line schema without fabricating old provenance', async () => {
    const t = setup();
    t.sqlite.exec(`CREATE TABLE bill_receipt_lines(id INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT NOT NULL, bill_id INTEGER NOT NULL, bill_item_id INTEGER NOT NULL, product_id INTEGER, location_id INTEGER NOT NULL, quantity REAL NOT NULL, stock_applied INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), reversed_at TEXT, UNIQUE(operation_id,bill_item_id));
      INSERT INTO bill_receipt_lines(operation_id,bill_id,bill_item_id,product_id,location_id,quantity,stock_applied,reversed_at) VALUES('old',1,1,7,1,1,1,'2026-01-01');`);
    await ensureBillReceiptOperations(t.db);
    expect(t.sqlite.prepare("SELECT opening_received,reversal_id,reversed_at FROM bill_receipt_lines WHERE operation_id='old'").get()).toMatchObject({ opening_received: null, reversal_id: null, reversed_at: '2026-01-01' });
  });

});
