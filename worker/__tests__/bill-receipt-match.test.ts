/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { registerInventoryOpsRoutes } from '../routes/inventoryOps';

function setup() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE bills (id INTEGER PRIMARY KEY, number TEXT, receive_status TEXT);
    CREATE TABLE bill_items (id INTEGER PRIMARY KEY, bill_id INTEGER, product_id INTEGER, product_name TEXT, quantity REAL, qty_received REAL);
    CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, sku TEXT, barcode TEXT);
    INSERT INTO bills VALUES (1, 'B-1', 'matched'), (2, 'B-2', 'pending');
    INSERT INTO bill_items VALUES (1, 1, NULL, 'Marble', 2, 2), (2, 1, 3, 'Other', 1, 0);
    INSERT INTO products VALUES (1, 'Marble', 'A', 'a'), (2, 'Marble', 'B', 'b'), (3, 'Other', 'C', 'c');
  `);
  const db = { prepare(sql: string) {
    return { args: [] as any[], bind(...args: any[]) { this.args = args; return this; },
      async first() { return sqlite.prepare(sql).get(...this.args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...this.args) }; },
      async run() { return sqlite.prepare(sql).run(...this.args); },
    };
  } };
  const app = new Hono<any>();
  registerInventoryOpsRoutes(app, {
    requireOwner: () => ({ ok: true }), requireBizMutator: () => ({ ok: true }), requireFloorStock: () => ({ ok: true }),
    sessionUserFromHeader: () => ({}), applyStockDelta: async () => {}, ensureValuationTables: async () => {},
    getValuationMethod: async () => 'average', runAutoTransfers: async () => {},
    ensureBillPaymentsTable: async () => {}, ensurePaymentHistoryTable: async () => {},
  });
  return { app, db, sqlite };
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
});
