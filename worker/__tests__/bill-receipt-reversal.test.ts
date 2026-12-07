/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { commitBillReceipt, ensureBillReceiptOperations, verifyReceiptReplay } from '../lib/billReceiptAtomic';
import { reverseBillReceipts } from '../lib/billReceiptReversal';

async function setup() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE bills(id INTEGER PRIMARY KEY, number TEXT, status TEXT, receive_status TEXT, amount_paid REAL, updated_at TEXT);
    CREATE TABLE bill_items(id INTEGER PRIMARY KEY, bill_id INTEGER, product_id INTEGER, quantity REAL, qty_received REAL);
    CREATE TABLE bill_payments(id INTEGER PRIMARY KEY, bill_id INTEGER, amount REAL);
    CREATE TABLE products(id INTEGER PRIMARY KEY, track_inventory INTEGER, stock_quantity REAL, updated_at TEXT);
    CREATE TABLE stock_locations(id INTEGER PRIMARY KEY, is_active INTEGER);
    CREATE TABLE stock_location_qty(location_id INTEGER, product_id INTEGER, quantity REAL, PRIMARY KEY(location_id, product_id));
    CREATE TABLE stock_location_revisions(location_id INTEGER, product_id INTEGER, revision INTEGER, updated_at TEXT, PRIMARY KEY(product_id, location_id));
    CREATE TABLE stock_movements(id INTEGER PRIMARY KEY, product_id INTEGER, type TEXT, quantity REAL, previous_quantity REAL, new_quantity REAL, reason TEXT, reference TEXT, created_by TEXT, location_id INTEGER);
    INSERT INTO bills VALUES(1, 'B1', 'draft', 'pending', 0, NULL);
    INSERT INTO bill_items VALUES(1, 1, 7, 5, 0), (2, 1, 8, 1, 0);
    INSERT INTO products VALUES(7, 1, 10, NULL), (8, 0, 0, NULL);
    INSERT INTO stock_locations VALUES(1, 1), (2, 1);`);
  let failAt = -1;
  const db = {
    prepare(sql: string) { return { args: [] as any[], bind(...args: any[]) { this.args = args; return this; },
      async first() { return sqlite.prepare(sql).get(...this.args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...this.args) }; },
      async run() { return sqlite.prepare(sql).run(...this.args); },
    }; },
    async batch(stmts: any[]) { sqlite.exec('BEGIN'); try { for (let i = 0; i < stmts.length; i++) { if (i === failAt) throw new Error('injected failure'); await stmts[i].run(); } sqlite.exec('COMMIT'); } catch (e) { sqlite.exec('ROLLBACK'); throw e; } },
  } as unknown as D1Database;
  await ensureBillReceiptOperations(db);
  const receive = async () => {
    await commitBillReceipt(db, { billId: '1', billNumber: 'B1', actor: 'alice', operationId: 'a', hash: 'a', locationId: 1,
      lines: [{ id: 1, productId: 7, quantity: 5, received: 0, delta: 2 }, { id: 2, productId: 8, quantity: 1, received: 0, delta: 1 }] });
    await commitBillReceipt(db, { billId: '1', billNumber: 'B1', actor: 'alice', operationId: 'b', hash: 'b', locationId: 2,
      lines: [{ id: 1, productId: 7, quantity: 5, received: 2, delta: 3 }] });
  };
  const cancelOrDelete = (action: 'cancel' | 'delete' = 'cancel', previousStatus: string | null = 'draft') => reverseBillReceipts(db, {
    billId: '1', billNumber: 'B1', previousStatus, action, actor: 'alice', amountPaid: null,
  });
  return { sqlite, db, receive, cancelOrDelete, setFailure: (i: number) => { failAt = i; } };
}

describe('purchase receipt reversal', () => {
  it('cancels tracked receipts at their original locations atomically and only once', async () => {
    const t = await setup(); await t.receive(); await t.cancelOrDelete();
    expect(t.sqlite.prepare('SELECT stock_quantity FROM products WHERE id=7').get()).toMatchObject({ stock_quantity: 10 });
    expect(t.sqlite.prepare('SELECT location_id,quantity FROM stock_location_qty ORDER BY location_id').all()).toEqual([expect.objectContaining({ location_id: 1, quantity: 10 }), expect.objectContaining({ location_id: 2, quantity: 0 })]);
    expect(t.sqlite.prepare("SELECT location_id,previous_quantity,new_quantity FROM stock_movements WHERE type='out' ORDER BY location_id").all()).toEqual([expect.objectContaining({ location_id: 1, previous_quantity: 15, new_quantity: 13 }), expect.objectContaining({ location_id: 2, previous_quantity: 13, new_quantity: 10 })]);
    expect(t.sqlite.prepare('SELECT status,receive_status FROM bills').get()).toMatchObject({ status: 'cancelled', receive_status: 'pending' });
    expect(t.sqlite.prepare('SELECT SUM(qty_received) AS n FROM bill_items').get()).toMatchObject({ n: 0 });
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bill_receipt_lines WHERE reversed_at IS NULL').get()).toMatchObject({ n: 0 });
    await expect(t.cancelOrDelete()).rejects.toThrow();
    expect(t.sqlite.prepare('SELECT stock_quantity FROM products WHERE id=7').get()).toMatchObject({ stock_quantity: 10 });
  });
  it('deletes a received bill without deleting the receipt and reversal history', async () => {
    const t = await setup(); await t.receive(); await t.cancelOrDelete('delete');
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bills').get()).toMatchObject({ n: 0 });
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bill_receipt_lines').get()).toMatchObject({ n: 3 });
    expect(t.sqlite.prepare('SELECT action FROM bill_receipt_reversals').get()).toMatchObject({ action: 'delete' });
    expect(t.sqlite.prepare('SELECT stock_quantity FROM products WHERE id=7').get()).toMatchObject({ stock_quantity: 10 });
  });
  it('refuses incomplete legacy history, paid bills and insufficient original-location stock', async () => {
    for (const fault of ['legacy', 'payment', 'location', 'global', 'missing_product']) {
      const t = await setup(); await t.receive();
      if (fault === 'legacy') t.sqlite.exec('DELETE FROM bill_receipt_lines WHERE id = 1');
      if (fault === 'payment') t.sqlite.exec('INSERT INTO bill_payments VALUES(1,1,5)');
      if (fault === 'location') t.sqlite.exec('UPDATE stock_location_qty SET quantity = 2 WHERE location_id = 2');
      if (fault === 'global') t.sqlite.exec('UPDATE products SET stock_quantity = 4 WHERE id = 7');
      if (fault === 'missing_product') t.sqlite.exec('DELETE FROM products WHERE id = 7');
      await expect(t.cancelOrDelete()).rejects.toThrow();
      expect(t.sqlite.prepare('SELECT status FROM bills').get()).toMatchObject({ status: 'draft' });
      expect(t.sqlite.prepare('SELECT COUNT(*) AS n FROM stock_movements WHERE type = \'out\'').get()).toMatchObject({ n: 0 });
    }
  });
  it('rejects inconsistent global and location stock without writing a reversal', async () => {
    const t = await setup(); await t.receive();
    t.sqlite.exec('UPDATE products SET stock_quantity=16 WHERE id=7');
    await expect(t.cancelOrDelete()).rejects.toThrow();
    expect(t.sqlite.prepare('SELECT status FROM bills').get()).toMatchObject({ status: 'draft' });
    expect(t.sqlite.prepare("SELECT count(*) AS n FROM stock_movements WHERE type='out'").get()).toMatchObject({ n: 0 });
  });
  it('rolls back if a trigger makes locations diverge during reversal', async () => {
    const t = await setup(); await t.receive();
    t.sqlite.exec(`CREATE TRIGGER bad_stock_update AFTER UPDATE OF stock_quantity ON products BEGIN
      UPDATE stock_location_qty SET quantity=quantity+1 WHERE product_id=NEW.id AND location_id=1;
    END`);
    const before = t.sqlite.prepare('SELECT * FROM stock_location_qty ORDER BY product_id, location_id').all();
    await expect(t.cancelOrDelete()).rejects.toThrow();
    expect(t.sqlite.prepare('SELECT * FROM stock_location_qty ORDER BY product_id, location_id').all()).toEqual(before);
    expect(t.sqlite.prepare("SELECT count(*) AS n FROM stock_movements WHERE type='out'").get()).toMatchObject({ n: 0 });
  });
  it('rolls back every reversal write on an injected failure', async () => {
    const t = await setup(); await t.receive();
    const tables = ['products', 'stock_location_qty', 'stock_location_revisions', 'stock_movements', 'bills', 'bill_items', 'bill_payments', 'bill_receipt_lines', 'bill_receipt_operations', 'bill_receipt_reversals', 'bill_receipt_reversal_allocations', 'bill_receipt_assertions'];
    const snapshot = () => Object.fromEntries(tables.map(name => [name, t.sqlite.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
    const before = snapshot();
    t.setFailure(8); await expect(t.cancelOrDelete()).rejects.toThrow('injected failure');
    expect(snapshot()).toEqual(before);
  });
  it.each(['cancel', 'delete'] as const)('links each reversed line to its own reversal for safe replay after %s', async action => {
    const t = await setup(); await t.receive(); await t.cancelOrDelete(action);
    const items = [{ bill_item_id: 1, qty_received: 2 }, { bill_item_id: 2, qty_received: 1 }];
    expect(await verifyReceiptReplay(t.db, 'a', '1', items)).toBe(true);
    const linked: any = t.sqlite.prepare("SELECT reversal_id FROM bill_receipt_lines WHERE operation_id='a' LIMIT 1").get();
    expect(linked.reversal_id).toBeTruthy();
    t.sqlite.prepare('DELETE FROM bill_receipt_reversals WHERE id=?').run(linked.reversal_id);
    t.sqlite.exec("INSERT INTO bill_receipt_reversals(bill_id,bill_number,action,actor) VALUES(1,'B1','cancel','other')");
    expect(await verifyReceiptReplay(t.db, 'a', '1', items)).toBe(false);
  });
  it('refuses to reverse a new receipt when its opening legacy quantity lacks location history', async () => {
    const t = await setup(); t.sqlite.exec('UPDATE bill_items SET qty_received=1 WHERE id=1');
    await commitBillReceipt(t.db, { billId: '1', billNumber: 'B1', actor: 'alice', operationId: 'legacy', hash: 'x', locationId: 1,
      lines: [{ id: 1, productId: 7, quantity: 5, received: 1, delta: 2 }] });
    expect(await verifyReceiptReplay(t.db, 'legacy', '1', [{ bill_item_id: 1, qty_received: 2 }])).toBe(true);
    await expect(t.cancelOrDelete()).rejects.toThrow();
    expect(t.sqlite.prepare('SELECT status FROM bills').get()).toMatchObject({ status: 'draft' });
  });

  it('reverses previously tracked receipt stock even after tracking is disabled', async () => {
    const t = await setup(); await t.receive();
    t.sqlite.exec('UPDATE products SET track_inventory=0 WHERE id=7');
    await t.cancelOrDelete();
    expect(t.sqlite.prepare('SELECT track_inventory, stock_quantity FROM products WHERE id=7').get()).toMatchObject({ track_inventory: 0, stock_quantity: 10 });
    expect(t.sqlite.prepare('SELECT quantity FROM stock_location_qty WHERE location_id=2 AND product_id=7').get()).toMatchObject({ quantity: 0 });
  });

  it.each(['location', 'global'] as const)('normalizes tiny %s shortage and uses the same deductions for stock and movements', async fault => {
    const t = await setup(); await t.receive();
    if (fault === 'location') t.sqlite.exec('UPDATE stock_location_qty SET quantity=3-0.0000000005 WHERE location_id=2 AND product_id=7');
    else t.sqlite.exec('UPDATE stock_location_qty SET quantity=2 WHERE location_id=1 AND product_id=7; UPDATE products SET stock_quantity=5-0.0000000005 WHERE id=7');
    const beforeGlobal = Number((t.sqlite.prepare('SELECT stock_quantity FROM products WHERE id=7').get() as any).stock_quantity);
    const before = t.sqlite.prepare('SELECT location_id, quantity FROM stock_location_qty WHERE product_id=7 ORDER BY location_id').all() as any[];
    await t.cancelOrDelete();
    const moves = t.sqlite.prepare("SELECT location_id, quantity FROM stock_movements WHERE type='out' ORDER BY location_id").all() as any[];
    const after = t.sqlite.prepare('SELECT location_id, quantity FROM stock_location_qty WHERE product_id=7 ORDER BY location_id').all() as any[];
    for (let n=0; n < before.length; n++) {
      expect(Number(before[n].quantity) - Number(after[n].quantity)).toBeCloseTo(Number(moves[n].quantity), 12);
      expect(Number(after[n].quantity)).toBeGreaterThanOrEqual(0);
    }
    const afterGlobal = Number((t.sqlite.prepare('SELECT stock_quantity FROM products WHERE id=7').get() as any).stock_quantity);
    expect(beforeGlobal - afterGlobal).toBeCloseTo(moves.reduce((sum, move) => sum + Number(move.quantity), 0), 12);
    expect(afterGlobal).toBeGreaterThanOrEqual(0);
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bill_receipt_reversal_allocations').get()).toMatchObject({ n: 0 });
  });
  it('retains exact fully funded fractional location allocations', async () => {
    const t = await setup(); await t.receive();
    t.sqlite.exec(`UPDATE bill_receipt_lines SET quantity=CASE location_id WHEN 1 THEN 0.1 ELSE 0.2 END WHERE product_id=7;
      UPDATE bill_items SET qty_received=0.1+0.2 WHERE product_id=7;
      UPDATE stock_location_qty SET quantity=CASE location_id WHEN 1 THEN 0.1 ELSE 0.2 END WHERE product_id=7;
      UPDATE products SET stock_quantity=0.1+0.2 WHERE id=7;`);
    await t.cancelOrDelete();
    const moves = t.sqlite.prepare("SELECT location_id, quantity FROM stock_movements WHERE type='out' AND product_id=7 ORDER BY location_id").all();
    expect(moves).toEqual([expect.objectContaining({ location_id: 1, quantity: 0.1 }), expect.objectContaining({ location_id: 2, quantity: 0.2 })]);
    expect(t.sqlite.prepare('SELECT stock_quantity FROM products WHERE id=7').get()).toMatchObject({ stock_quantity: 0 });
    expect(t.sqlite.prepare('SELECT quantity FROM stock_location_qty WHERE product_id=7 ORDER BY location_id').all()).toEqual([expect.objectContaining({ quantity: 0 }), expect.objectContaining({ quantity: 0 })]);
  });
  it.each(['location', 'global'] as const)('still rejects a %s shortage beyond the tolerance', async fault => {
    const t = await setup(); await t.receive();
    if (fault === 'location') t.sqlite.exec('UPDATE stock_location_qty SET quantity=3-0.000001 WHERE location_id=2 AND product_id=7');
    else t.sqlite.exec('UPDATE products SET stock_quantity=5-0.000001 WHERE id=7');
    await expect(t.cancelOrDelete()).rejects.toThrow();
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM stock_movements WHERE type=\'out\'').get()).toMatchObject({ n: 0 });
    expect(t.sqlite.prepare('SELECT count(*) AS n FROM bill_receipt_reversal_allocations').get()).toMatchObject({ n: 0 });
  });

});
