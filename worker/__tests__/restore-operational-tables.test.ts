/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { RestoreHub } from '../durable/RestoreHub';

it('creates the lazy bank and receipt tables before the restore hub writes them', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const db = {
    prepare(sql: string) { return { args: [] as any[], bind(...args: any[]) { this.args = args; return this; },
      async all() { return { results: sqlite.prepare(sql).all(...this.args) }; },
      async run() { const r = sqlite.prepare(sql).run(...this.args); return { meta: { changes: Number(r.changes) } }; },
    }; },
    async batch(stmts: any[]) { sqlite.exec('BEGIN'); try { for (const stmt of stmts) await stmt.run(); sqlite.exec('COMMIT'); } catch (e) { sqlite.exec('ROLLBACK'); throw e; } },
  };
  const order = ['bank_statement_matches', 'bank_statement_match_events', 'bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals'];
  const payload = { tables: {
    bank_statement_matches: [{ id: 1, statement_hash: 'a', row_index: 0, expense_id: 1, statement_date: '2026-01-01', cents: -100, currency: 'MAD', description_hash: 'x', ledger_created_at: '', created_by: 'x', operation_id: 'a' }],
    bank_statement_match_events: [{ id: 1, operation_id: 'a', action: 'match', match_id: 1, expense_id: 1, statement_hash: 'a', row_index: 0, actor: 'x' }],
    bill_receipt_operations: [{ operation_id: 'b', request_hash: 'x', bill_id: 1 }],
    bill_receipt_lines: [{ id: 1, operation_id: 'b', bill_id: 1, bill_item_id: 1, product_id: 1, location_id: 1, quantity: 1, stock_applied: 1 }],
    bill_receipt_reversals: [{ id: 1, bill_id: 1, bill_number: 'B1', action: 'cancel', actor: 'x' }],
  } };
  const store = new Map<string, any>([['job', { id: 'restore-test', status: 'running', work_key: 'work', table_order: order, table_index: 0 }]]);
  const state = { storage: { get: async (key: string) => store.get(key), put: async (key: string, value: any) => { store.set(key, value); }, setAlarm: async () => {} } };
  const env = { DB: db, IMAGES: { get: async () => ({ json: async () => payload }), delete: async () => {} } };
  const hub = new RestoreHub(state as any, env as any);
  for (let i = 0; i <= order.length; i++) await hub.alarm();
  expect(store.get('job').status).toBe('ok');
  for (const table of order) expect(sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toMatchObject({ n: 1 });
  sqlite.close();
});

it('fails the job and rolls back the first table batch rather than reporting success on a bad row', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("CREATE TABLE products(id INTEGER PRIMARY KEY, name TEXT NOT NULL); INSERT INTO products VALUES(1, 'original'); CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO clients VALUES(2, 'untouched');");
  const db = {
    prepare(sql: string) { return { args: [] as any[], bind(...args: any[]) { this.args = args; return this; }, async run() { return sqlite.prepare(sql).run(...this.args); } }; },
    async batch(stmts: any[]) { sqlite.exec('BEGIN'); try { for (const stmt of stmts) await stmt.run(); sqlite.exec('COMMIT'); return []; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } },
  };
  const tables = { products: [{ id: 3, name: null }], clients: [{ id: 4, name: 'must not be written' }] };
  const store = new Map<string, any>([['job', { id: 'failure', status: 'running', work_key: 'work', table_order: ['products', 'clients'], table_index: 0 }]]);
  const state = { storage: { get: async (k: string) => store.get(k), put: async (k: string, v: any) => { store.set(k, v); }, setAlarm: async () => {} } };
  const hub = new RestoreHub(state as any, { DB: db, IMAGES: { get: async () => ({ json: async () => ({ tables }) }) } } as any);
  await hub.alarm(); await hub.alarm();
  expect(store.get('job')).toMatchObject({ status: 'failed', error: 'RESTORE_TABLE_FAILED', table_index: 0 });
  expect(sqlite.prepare('SELECT * FROM products').all()).toEqual([expect.objectContaining({ id: 1, name: 'original' })]);
  expect(sqlite.prepare('SELECT * FROM clients').all()).toEqual([expect.objectContaining({ id: 2, name: 'untouched' })]);
  sqlite.close();
});

it('clears explicitly empty tables while leaving absent tables alone', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("CREATE TABLE products(id INTEGER PRIMARY KEY); INSERT INTO products VALUES(1); CREATE TABLE clients(id INTEGER PRIMARY KEY); INSERT INTO clients VALUES(2);");
  const db = { prepare(sql: string) { return { async run() { return sqlite.prepare(sql).run(); } }; } };
  const store = new Map<string, any>([['job', { id: 'empty', status: 'running', work_key: 'work', table_order: ['products'], table_index: 0 }]]);
  const state = { storage: { get: async (k: string) => store.get(k), put: async (k: string, v: any) => { store.set(k, v); }, setAlarm: async () => {} } };
  const hub = new RestoreHub(state as any, { DB: db, IMAGES: { get: async () => ({ json: async () => ({ tables: { products: [] } }) }), delete: async () => {} } } as any);
  await hub.alarm(); await hub.alarm();
  expect(store.get('job').status).toBe('ok');
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM products').get()).toMatchObject({ n: 0 });
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM clients').get()).toMatchObject({ n: 1 });
  sqlite.close();
});

it('does not treat an absent table as an explicitly empty snapshot', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec('CREATE TABLE products(id INTEGER PRIMARY KEY); INSERT INTO products VALUES(1);');
  const db = { prepare(sql: string) { return { async run() { return sqlite.prepare(sql).run(); } }; } };
  const store = new Map<string, any>([['job', { id: 'missing', status: 'running', work_key: 'work', table_order: ['products'], table_index: 0 }]]);
  const state = { storage: { get: async (k: string) => store.get(k), put: async (k: string, v: any) => { store.set(k, v); }, setAlarm: async () => {} } };
  const hub = new RestoreHub(state as any, { DB: db, IMAGES: { get: async () => ({ json: async () => ({ tables: {} }) }) } } as any);
  await hub.alarm();
  expect(store.get('job')).toMatchObject({ status: 'failed', error: 'RESTORE_TABLE_MISSING' });
  expect(sqlite.prepare('SELECT count(*) AS n FROM products').get()).toMatchObject({ n: 1 });
  sqlite.close();
});
