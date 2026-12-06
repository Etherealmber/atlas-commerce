/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { registerInventoryOpsRoutes } from '../routes/inventoryOps';

function setup() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE bills (id INTEGER PRIMARY KEY, number TEXT, receive_status TEXT, status TEXT);
    CREATE TABLE bill_items (id INTEGER PRIMARY KEY, bill_id INTEGER, product_id INTEGER, product_name TEXT, quantity REAL, qty_received REAL);
    CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, sku TEXT, barcode TEXT);
    INSERT INTO bills VALUES (1, 'B-1', 'matched', 'draft'), (2, 'B-2', 'pending', 'draft');
    INSERT INTO bill_items VALUES (1, 1, NULL, 'Marble', 2, 2), (2, 1, 3, 'Other', 1, 0);
    INSERT INTO products VALUES (1, 'Marble', 'A', 'a'), (2, 'Marble', 'B', 'b'), (3, 'Other', 'C', 'c');
  `);
  let beforeUpdate: (() => void) | undefined;
  const movements: any[] = [];
  const db = { prepare(sql: string) {
    return { args: [] as any[], bind(...args: any[]) { this.args = args; return this; },
      async first() { return sqlite.prepare(sql).get(...this.args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...this.args) }; },
      async run() { if (sql.includes('UPDATE bill_items SET qty_received = ?') && beforeUpdate) { const fn = beforeUpdate; beforeUpdate = undefined; fn(); } const result = sqlite.prepare(sql).run(...this.args); return { meta: { changes: Number(result.changes) } }; },
    };
  } };
  const app = new Hono<any>();
  registerInventoryOpsRoutes(app, {
    requireOwner: () => ({ ok: true }), requireBizMutator: () => ({ ok: true }), requireFloorStock: () => ({ ok: true }),
    sessionUserFromHeader: () => ({}), applyStockDelta: async (...args: any[]) => { movements.push(args); }, ensureValuationTables: async () => {},
    getValuationMethod: async () => 'average', runAutoTransfers: async () => {},
    ensureBillPaymentsTable: async () => {}, ensurePaymentHistoryTable: async () => {},
  });
  return { app, db, sqlite, movements, setBeforeUpdate: (fn: () => void) => { beforeUpdate = fn; } };
}

describe('purchase bill receipt comparison', () => {
  it('never claims a three-way match and does not duplicate unlinked product names', async () => {
    const { app, db, sqlite } = setup();
    const get = async (id: number) => (await app.request(`/api/bills/${id}/match`, {}, { DB: db })).json() as any;
    const partial = (await get(1)).data;
    expect(partial.lines).toHaveLength(2);
    expect(partial.lines[0].product_id).toBeNull();
    expect(partial.receipt_complete).toBe(false);
    expect(partial.three_way_ok).toBe(false);
    expect(partial.three_way_status).toBe('unavailable');
    sqlite.exec('UPDATE bill_items SET qty_received = quantity WHERE bill_id = 1');
    const complete = (await get(1)).data;
    expect(complete.receipt_complete).toBe(true);
    expect(complete.three_way_ok).toBe(false);
    const empty = (await get(2)).data;
    expect(empty.receipt_complete).toBe(false);
    expect(empty.three_way_ok).toBe(false);
  });
  it('rejects invalid, duplicate, foreign and excessive lines before changing any receipt', async () => {
    const { app, db, sqlite } = setup();
    const post = (items: unknown) => app.request('/api/bills/1/receive', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }),
    }, { DB: db });
    const valid = { bill_item_id: 2, qty_received: 1 };
    for (const invalid of [
      [], [valid, valid], [valid, { bill_item_id: 999, qty_received: 1 }],
      [valid, { bill_item_id: 1, qty_received: 1 }],
      [valid, { bill_item_id: 1, qty_received: 'NaN' }],
      [valid, { bill_item_id: 1, qty_received: true }],
      [valid, { bill_item_id: 1, qty_received: -1 }],
      Array.from({ length: 501 }, () => ({ ...valid })),
    ]) {
      const response = await post(invalid);
      expect([400, 409]).toContain(response.status);
      expect(sqlite.prepare('SELECT qty_received FROM bill_items WHERE id = 2').get()).toMatchObject({ qty_received: 0 });
    }
  });

  it('does not create stock after the bill was deleted between validation and receipt update', async () => {
    const t = setup();
    t.setBeforeUpdate(() => t.sqlite.exec('DELETE FROM bill_items WHERE bill_id = 1; DELETE FROM bills WHERE id = 1'));
    const response = await t.app.request('/api/bills/1/receive', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ bill_item_id: 2, qty_received: 1 }] }),
    }, { DB: t.db });
    expect(response.status).toBe(409);
    expect((await response.json() as any).code).toBe('RECEIPT_QUANTITY_CONFLICT');
    expect(t.movements).toEqual([]);
  });

  it('rejects a stale quantity without applying another stock movement', async () => {
    const t = setup();
    t.setBeforeUpdate(() => t.sqlite.exec('UPDATE bill_items SET qty_received = 1 WHERE id = 2'));
    const response = await t.app.request('/api/bills/1/receive', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ bill_item_id: 2, qty_received: 1 }] }),
    }, { DB: t.db });
    expect(response.status).toBe(409);
    expect(t.movements).toEqual([]);
  });

  it('still records a valid receipt and applies its stock delta', async () => {
    const t = setup();
    const response = await t.app.request('/api/bills/1/receive', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ bill_item_id: 2, qty_received: 1 }] }),
    }, { DB: t.db });
    expect(response.status).toBe(200);
    expect(t.sqlite.prepare('SELECT qty_received FROM bill_items WHERE id = 2').get()).toMatchObject({ qty_received: 1 });
    expect(t.movements).toHaveLength(1);
    expect(t.movements[0][1]).toBe(3);
    expect(t.movements[0][2]).toBe(1);
  });

});
