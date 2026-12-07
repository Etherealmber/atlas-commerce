/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import * as backupRoutes from '../routes/backups';
import { fixtureRestoreEvidence } from './fixtures/restore-guard-evidence';
import { commitBillReceipt, ensureBillReceiptOperations, verifyReceiptReplay } from '../lib/billReceiptAtomic';
import { restoreFromBackupPayload } from '../routes/backups';
import { reverseBillReceipts } from '../lib/billReceiptReversal';
import { RestoreHub } from '../durable/RestoreHub';

const names = ['stock_locations', 'products', 'bills', 'bill_items', 'bill_payments', 'stock_location_qty', 'stock_location_revisions', 'stock_movements', 'bill_receipt_operations', 'bill_receipt_reversals', 'bill_receipt_lines'];
async function setup() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE bills(id INTEGER PRIMARY KEY, number TEXT, status TEXT, receive_status TEXT, amount_paid REAL, updated_at TEXT);
    CREATE TABLE bill_items(id INTEGER PRIMARY KEY, bill_id INTEGER, product_id INTEGER, quantity REAL, qty_received REAL);
    CREATE TABLE bill_payments(id INTEGER PRIMARY KEY, bill_id INTEGER);
    CREATE TABLE products(id INTEGER PRIMARY KEY, track_inventory INTEGER, stock_quantity REAL, updated_at TEXT);
    CREATE TABLE stock_locations(id INTEGER PRIMARY KEY, is_active INTEGER);
    CREATE TABLE stock_location_qty(location_id INTEGER, product_id INTEGER, quantity REAL, PRIMARY KEY(location_id, product_id));
    CREATE TABLE stock_location_revisions(location_id INTEGER, product_id INTEGER, revision INTEGER, updated_at TEXT, PRIMARY KEY(product_id, location_id));
    CREATE TABLE stock_movements(id INTEGER PRIMARY KEY, product_id INTEGER, type TEXT, quantity REAL, previous_quantity REAL, new_quantity REAL, reason TEXT, reference TEXT, created_by TEXT, location_id INTEGER);`);
  let failAt = -1;
  const db = {
    prepare(sql: string) { return { args: [] as any[], bind(...args: any[]) { this.args = args; return this; },
      async first() { return sqlite.prepare(sql).get(...this.args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...this.args) }; },
      async run() { const r = sqlite.prepare(sql).run(...this.args); return { meta: { changes: Number(r.changes) } }; },
    }; },
    async batch(stmts: any[]) { sqlite.exec('BEGIN'); try { const out=[]; for (let i=0;i<stmts.length;i++) { if (i===failAt) throw new Error('injected'); out.push(await stmts[i].run()); } sqlite.exec('COMMIT'); return out; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } },
  } as unknown as D1Database;
  await ensureBillReceiptOperations(db);
  return { sqlite, db, setFailure(n: number) { failAt=n; } };
}
async function snapshot() {
  const t=await setup();
  t.sqlite.exec("INSERT INTO stock_locations VALUES(1,1); INSERT INTO products VALUES(7,1,0,NULL); INSERT INTO bills VALUES(1,'B1','draft','pending',0,NULL); INSERT INTO bill_items VALUES(1,1,7,5,0);");
  await commitBillReceipt(t.db, { billId: '1', billNumber: 'B1', actor: 'alice', operationId: 'op', hash: 'hash', locationId: 1, lines: [{ id: 1, productId: 7, quantity: 5, received: 0, delta: 2 }] });
  return Object.fromEntries(names.map(name => [name, t.sqlite.prepare(`SELECT * FROM ${name}`).all()]));
}

it('restores a coherent receipt group into an empty database atomically and permits replay', async () => {
  const tables = await snapshot(); const t = await setup();
  await restoreFromBackupPayload(t.db, { tables });
  expect(await verifyReceiptReplay(t.db, 'op', '1', [{ bill_item_id: 1, qty_received: 2 }])).toBe(true);
  expect(t.sqlite.prepare('SELECT stock_quantity FROM products').get()).toMatchObject({ stock_quantity: 2 });
  expect(t.sqlite.prepare('SELECT quantity FROM stock_location_qty').get()).toMatchObject({ quantity: 2 });
});

it('rejects incompatible destinations before writing receipt history', async () => {
  const tables = await snapshot(); const t = await setup();
  t.sqlite.exec('INSERT INTO products VALUES(7,1,99,NULL)');
  await expect(restoreFromBackupPayload(t.db, { tables })).rejects.toThrow();
  expect(t.sqlite.prepare('SELECT stock_quantity FROM products').get()).toMatchObject({ stock_quantity: 99 });
  expect(t.sqlite.prepare('SELECT count(*) AS n FROM bill_receipt_operations').get()).toMatchObject({ n: 0 });
  expect(await verifyReceiptReplay(t.db, 'op', '1', [{ bill_item_id: 1, qty_received: 2 }])).toBe(false);
});

it('rolls back a mismatched snapshot and injected mid-group failures', async () => {
  for (const fault of ['stock', 'item', 'failure', 'missing', 'movement', 'revision', 'bad-quantity']) {
    const tables: any = await snapshot(); const t=await setup();
    if (fault === 'stock') tables.products[0].stock_quantity=99;
    if (fault === 'item') tables.bill_items[0].qty_received=1;
    if (fault === 'missing') delete tables.stock_movements;
    if (fault === 'movement') tables.stock_movements = [];
    if (fault === 'revision') tables.stock_location_revisions = [];
    if (fault === 'bad-quantity') tables.bill_receipt_lines[0].quantity = 'not a quantity';
    if (fault === 'failure') t.setFailure(4);
    await expect(restoreFromBackupPayload(t.db, { tables })).rejects.toThrow();
    for (const name of names) expect(t.sqlite.prepare(`SELECT count(*) AS n FROM ${name}`).get()).toMatchObject({ n: 0 });
    expect(await verifyReceiptReplay(t.db, 'op', '1', [{ bill_item_id: 1, qty_received: 2 }])).toBe(false);
  }
});

it('permits coherent receipts whose stock was subsequently consumed', async () => {
  const tables: any = await snapshot(); const t = await setup();
  tables.products[0].stock_quantity = 0;
  tables.stock_location_qty[0].quantity = 0;
  await restoreFromBackupPayload(t.db, { tables });
  expect(await verifyReceiptReplay(t.db, 'op', '1', [{ bill_item_id: 1, qty_received: 2 }])).toBe(true);
});

it('preserves a specifically linked reversed receipt when its bill was deleted', async () => {
  const tables: any = await snapshot(); const origin = await setup();
  await restoreFromBackupPayload(origin.db, { tables });
  await reverseBillReceipts(origin.db, { billId: '1', billNumber: 'B1', previousStatus: 'draft', action: 'delete', actor: 'alice', amountPaid: null });
  const deletedSnapshot = Object.fromEntries(names.map(name => [name, origin.sqlite.prepare(`SELECT * FROM ${name}`).all()]));
  const dest = await setup();
  await restoreFromBackupPayload(dest.db, { tables: deletedSnapshot });
  expect(await verifyReceiptReplay(dest.db, 'op', '1', [{ bill_item_id: 1, qty_received: 2 }])).toBe(true);
});

it('replaces a complete receipt group together through RestoreHub', async () => {
  const tables = await snapshot(); const dest = await setup();
  dest.sqlite.exec("INSERT INTO products VALUES(7,1,99,NULL); INSERT INTO stock_locations VALUES(1,1); INSERT INTO stock_location_qty VALUES(1,7,99);");
  vi.spyOn(backupRoutes, 'readPreRestoreBackupEvidence').mockImplementation(async () => fixtureRestoreEvidence(dest.sqlite, names));
  const store = new Map<string, any>([['job', { id: 'hub-group', status: 'running', start: true, work_key: 'work', table_order: names, table_index: 0 }]]);
  const state = { blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(), storage: { get: async (k: string) => store.get(k), put: async (k: string, v: any) => { store.set(k,v); }, setAlarm: async () => {}, deleteAlarm: async () => {} } };
  const hub = new RestoreHub(state as any, { DB: dest.db, IMAGES: { get: async () => ({ json: async () => ({ tables }) }), delete: async () => {} } } as any);
  await hub.alarm();
  expect(store.get('job').status).toBe('ok');
  expect(dest.sqlite.prepare('SELECT stock_quantity FROM products WHERE id=7').get()).toMatchObject({ stock_quantity: 2 });
  expect(await verifyReceiptReplay(dest.db, 'op', '1', [{ bill_item_id: 1, qty_received: 2 }])).toBe(true);
});

it('rolls back a complete RestoreHub replacement if its receipt stock is inconsistent', async () => {
  const tables: any = await snapshot(); tables.products[0].stock_quantity = 99;
  const dest = await setup(); dest.sqlite.exec("INSERT INTO products VALUES(7,1,8,NULL)");
  vi.spyOn(backupRoutes, 'readPreRestoreBackupEvidence').mockImplementation(async () => fixtureRestoreEvidence(dest.sqlite, names));
  const store = new Map<string, any>([['job', { id: 'bad-group', status: 'running', start: true, work_key: 'work', table_order: names, table_index: 0 }]]);
  const state = { blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(), storage: { get: async (k: string) => store.get(k), put: async (k: string, v: any) => { store.set(k,v); }, setAlarm: async () => {}, deleteAlarm: async () => {} } };
  const hub = new RestoreHub(state as any, { DB: dest.db, IMAGES: { get: async () => ({ json: async () => ({ tables }) }), delete: async () => {} } } as any);
  await hub.alarm(); expect(store.get('job')).toMatchObject({ status: 'failed', error: 'RESTORE_BATCH_FAILED' });
  expect(dest.sqlite.prepare('SELECT stock_quantity FROM products').get()).toMatchObject({ stock_quantity: 8 });
  expect(dest.sqlite.prepare('SELECT count(*) AS n FROM bill_receipt_operations').get()).toMatchObject({ n: 0 });
});

it('restores receipts moved away from their original location but refuses reversal without original stock', async () => {
  const tables: any = await snapshot(); const t = await setup();
  tables.stock_locations.push({ id: 2, is_active: 1 });
  tables.stock_location_qty = [{ location_id: 2, product_id: 7, quantity: 2 }];
  await restoreFromBackupPayload(t.db, { tables });
  await expect(reverseBillReceipts(t.db, { billId: '1', billNumber: 'B1', previousStatus: 'draft', action: 'cancel', actor: 'alice', amountPaid: null })).rejects.toThrow();
  expect(t.sqlite.prepare('SELECT quantity FROM stock_location_qty WHERE location_id=2').get()).toMatchObject({ quantity: 2 });
});

it('imports vendors before receipt bills in the same transaction and rolls both back on failure', async () => {
  const tables: any = await snapshot();
  tables.bills[0].vendor_id = 17;
  tables.vendors = [{ id: 17, name: 'supplier' }];
  for (const fail of [false, true]) {
    const t = await setup();
    t.sqlite.exec('PRAGMA foreign_keys=ON; CREATE TABLE vendors(id INTEGER PRIMARY KEY, name TEXT); ALTER TABLE bills ADD COLUMN vendor_id INTEGER REFERENCES vendors(id);');
    if (fail) t.setFailure(5);
    if (fail) await expect(restoreFromBackupPayload(t.db, { tables })).rejects.toThrow();
    else await restoreFromBackupPayload(t.db, { tables });
    expect(t.sqlite.prepare('SELECT COUNT(*) AS n FROM vendors').get()).toMatchObject({ n: fail ? 0 : 1 });
    expect(t.sqlite.prepare('SELECT COUNT(*) AS n FROM bills').get()).toMatchObject({ n: fail ? 0 : 1 });
  }
});

it('rejects a missing referenced vendor without committing a receipt group', async () => {
  const tables: any = await snapshot(); tables.bills[0].vendor_id = 17; tables.vendors = [];
  const t = await setup();
  t.sqlite.exec('PRAGMA foreign_keys=ON; CREATE TABLE vendors(id INTEGER PRIMARY KEY, name TEXT); ALTER TABLE bills ADD COLUMN vendor_id INTEGER REFERENCES vendors(id);');
  await expect(restoreFromBackupPayload(t.db, { tables })).rejects.toThrow();
  expect(t.sqlite.prepare('SELECT COUNT(*) AS n FROM bill_receipt_operations').get()).toMatchObject({ n: 0 });
});
