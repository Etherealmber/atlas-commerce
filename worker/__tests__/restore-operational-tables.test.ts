/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import * as backupRoutes from '../routes/backups';
import { fixtureRestoreEvidence } from './fixtures/restore-guard-evidence';
import { processClaimedRestoreJob } from '../lib/restoreJobProcessor';
import { createMemoryRestoreCoordinator } from './fixtures/memory-restore-coordinator';
import type { RestoreJobState } from '../lib/restoreCoordinator';

function dbFor(sqlite: DatabaseSync) {
  return {
    sqlite,
    prepare(sql: string) {
      return {
        args: [] as any[],
        bind(...args: any[]) { this.args = args; return this; },
        async first() { return sqlite.prepare(sql).get(...this.args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...this.args) }; },
        async run() { const result = sqlite.prepare(sql).run(...this.args); return { success: true, meta: { changes: Number(result.changes) } }; },
      };
    },
    async batch(stmts: any[]) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const stmt of stmts) results.push(await stmt.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

function workerFor(db: any, tables: Record<string, unknown>, order: string[], extra: Partial<RestoreJobState> = {}) {
  vi.spyOn(backupRoutes, 'readPreRestoreBackupEvidence').mockImplementation(async () => fixtureRestoreEvidence(db.sqlite, order));
  const coordinator = createMemoryRestoreCoordinator();
  const job: RestoreJobState = {
    id: 'restore-test', status: 'running', start: true,
    work_key: 'backups/restore-work/restore-test.json', table_order: order, table_index: 0,
    ...extra,
  };
  const task = coordinator.claimRestore(job);
  const env: any = {
    DB: db,
    IMAGES: {
      get: async (key: string) => key === job.work_key ? { json: async () => ({ tables }) } : null,
      delete: async () => {},
    },
  };
  return { coordinator, task, env };
}

async function run(fixture: ReturnType<typeof workerFor>) {
  await processClaimedRestoreJob(fixture.env, fixture.coordinator.actor, fixture.task.job, fixture.task.lease_token);
  return fixture.coordinator.getRestore();
}

it('creates lazy bank and receipt schemas before restoring selected tables', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const db = dbFor(sqlite);
  const order = ['bank_statement_matches', 'bank_statement_match_events', 'bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals'];
  const tables = {
    bank_statement_matches: [{ id: 1, statement_hash: 'a', row_index: 0, expense_id: 1, statement_date: '2026-01-01', cents: -100, currency: 'MAD', description_hash: 'x', ledger_created_at: '', created_by: 'x', operation_id: 'a' }],
    bank_statement_match_events: [], bill_receipt_operations: [], bill_receipt_lines: [], bill_receipt_reversals: [],
  };
  const fixture = workerFor(db, tables, order);
  expect(await run(fixture)).toMatchObject({ status: 'ok' });
  expect(sqlite.prepare('SELECT count(*) AS n FROM bank_statement_matches').get()).toMatchObject({ n: 1 });
  for (const table of order.slice(1)) expect(sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toMatchObject({ n: 0 });
  sqlite.close();
});

it('rolls back all tables if a later table has a bad row', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("CREATE TABLE products(id INTEGER PRIMARY KEY, name TEXT NOT NULL); INSERT INTO products VALUES(1, 'original'); CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT NOT NULL); INSERT INTO clients VALUES(2, 'untouched');");
  const fixture = workerFor(dbFor(sqlite), { products: [{ id: 3, name: 'new' }], clients: [{ id: 4, name: null }] }, ['products', 'clients']);
  expect(await run(fixture)).toMatchObject({ status: 'failed', error: 'RESTORE_BATCH_FAILED' });
  expect(sqlite.prepare('SELECT * FROM products').all()).toEqual([expect.objectContaining({ id: 1, name: 'original' })]);
  expect(sqlite.prepare('SELECT * FROM clients').all()).toEqual([expect.objectContaining({ id: 2, name: 'untouched' })]);
  expect(sqlite.prepare('SELECT count(*) AS n FROM restore_atomic_commits').get()).toMatchObject({ n: 0 });
  sqlite.close();
});

it('clears explicitly empty tables and leaves absent tables alone', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE products(id INTEGER PRIMARY KEY); INSERT INTO products VALUES(1); CREATE TABLE clients(id INTEGER PRIMARY KEY); INSERT INTO clients VALUES(2);');
  const fixture = workerFor(dbFor(sqlite), { products: [] }, ['products']);
  expect(await run(fixture)).toMatchObject({ status: 'ok' });
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM products').get()).toMatchObject({ n: 0 });
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM clients').get()).toMatchObject({ n: 1 });
  sqlite.close();
});

it('rejects missing tables and legacy partially completed jobs before replacement', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE products(id INTEGER PRIMARY KEY); INSERT INTO products VALUES(1);');
  const missing = workerFor(dbFor(sqlite), {}, ['products']);
  expect(await run(missing)).toMatchObject({ status: 'failed', error: 'RESTORE_TABLE_MISSING' });
  expect(sqlite.prepare('SELECT count(*) AS n FROM products').get()).toMatchObject({ n: 1 });
  const legacy = workerFor(dbFor(sqlite), { products: [] }, ['products'], { table_index: 1 });
  expect(await run(legacy)).toMatchObject({ status: 'failed', error: 'RESTORE_LEGACY_PARTIAL' });
  expect(sqlite.prepare('SELECT count(*) AS n FROM products').get()).toMatchObject({ n: 1 });
  sqlite.close();
});

it('recognizes an already committed job without overwriting writes made after publication', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO clients VALUES(1,'old');");
  const fixture = workerFor(dbFor(sqlite), { clients: [{ id: 1, name: 'snapshot' }] }, ['clients']);
  const finished = await run(fixture);
  expect(finished).toMatchObject({ status: 'ok', commit_started: true });
  sqlite.exec("UPDATE clients SET name='after restore' WHERE id=1");
  const replay = fixture.coordinator.claimRestore({ ...finished!, status: 'running' });
  await processClaimedRestoreJob(fixture.env, fixture.coordinator.actor, replay.job, replay.lease_token);
  expect(fixture.coordinator.getRestore()).toMatchObject({ status: 'ok' });
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'after restore' });
  sqlite.close();
});

it('refuses incomplete receipt replacement before touching operational history', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE products(id INTEGER PRIMARY KEY); INSERT INTO products VALUES(1);');
  const db = dbFor(sqlite);
  const { ensureBillReceiptOperations } = await import('../lib/billReceiptAtomic');
  await ensureBillReceiptOperations(db as unknown as D1Database);
  sqlite.exec("INSERT INTO bill_receipt_operations(operation_id,request_hash,bill_id) VALUES('op','hash',1)");
  const fixture = workerFor(db, { bill_receipt_operations: [{ operation_id: 'new' }] }, ['bill_receipt_operations']);
  expect(await run(fixture)).toMatchObject({ status: 'failed', error: 'RESTORE_RECEIPT_GROUP_INCOMPLETE' });
  expect(sqlite.prepare('SELECT id FROM products').get()).toMatchObject({ id: 1 });
  expect(sqlite.prepare('SELECT operation_id FROM bill_receipt_operations').get()).toMatchObject({ operation_id: 'op' });
  sqlite.close();
});

it('rejects oversized and incomplete receipt snapshots before any replacement', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY); INSERT INTO clients VALUES(1);');
  const tooBig = workerFor(dbFor(sqlite), { clients: Array.from({ length: 5001 }, (_, id) => ({ id: id + 2 })) }, ['clients']);
  expect(await run(tooBig)).toMatchObject({ status: 'failed', error: 'RESTORE_TOO_LARGE' });
  expect(sqlite.prepare('SELECT id FROM clients').get()).toMatchObject({ id: 1 });
  const incomplete = workerFor(dbFor(sqlite), { bill_receipt_operations: [{ operation_id: 'a' }] }, ['bill_receipt_operations']);
  expect(await run(incomplete)).toMatchObject({ status: 'failed', error: 'RESTORE_RECEIPT_GROUP_INCOMPLETE' });
  sqlite.close();
});

it('rolls back all selected tables when a deferred foreign key fails at commit', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE clients(id INTEGER PRIMARY KEY); CREATE TABLE invoices(id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients(id)); INSERT INTO clients VALUES(1); INSERT INTO invoices VALUES(1,1);");
  const fixture = workerFor(dbFor(sqlite), { clients: [{ id: 2 }], invoices: [{ id: 3, client_id: 99 }] }, ['clients', 'invoices']);
  expect(await run(fixture)).toMatchObject({ status: 'failed', error: 'RESTORE_FOREIGN_KEY_CONSTRAINT' });
  expect(sqlite.prepare('SELECT id FROM clients').get()).toMatchObject({ id: 1 });
  expect(sqlite.prepare('SELECT client_id FROM invoices').get()).toMatchObject({ client_id: 1 });
  sqlite.close();
});

it('keeps an unreadable commit outcome uncertain, then checks its marker without replaying', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO clients VALUES(1,'old');");
  const db: any = dbFor(sqlite);
  const batch = db.batch.bind(db);
  const prepare = db.prepare.bind(db);
  let lost = false;
  let markerFailure = false;
  db.batch = async (stmts: any[]) => { await batch(stmts); lost = true; throw new Error('response lost'); };
  db.prepare = (sql: string) => {
    const stmt = prepare(sql);
    if (sql.includes('SELECT payload_hash FROM restore_atomic_commits')) {
      const first = stmt.first.bind(stmt);
      stmt.first = async () => {
        if (lost && !markerFailure) { markerFailure = true; throw new Error('marker unavailable'); }
        return first();
      };
    }
    return stmt;
  };
  const fixture = workerFor(db, { clients: [{ id: 1, name: 'snapshot' }] }, ['clients']);
  expect(await run(fixture)).toMatchObject({ status: 'running', error: 'RESTORE_COMMIT_UNCERTAIN', commit_started: true });
  sqlite.exec("UPDATE clients SET name='later' WHERE id=1");
  const retry = fixture.coordinator.claimRestore({ ...fixture.coordinator.getRestore()!, status: 'running' });
  await processClaimedRestoreJob(fixture.env, fixture.coordinator.actor, retry.job, retry.lease_token);
  expect(fixture.coordinator.getRestore()).toMatchObject({ status: 'ok' });
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'later' });
  sqlite.close();
});

it('resolves an uncertain committed restore using the D1 marker when R2 is unavailable', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO clients VALUES(1,'old');");
  const db: any = dbFor(sqlite);
  const batch = db.batch.bind(db);
  const prepare = db.prepare.bind(db);
  let lost = false;
  let r2Available = true;
  db.batch = async (stmts: any[]) => { await batch(stmts); lost = true; throw new Error('lost batch response'); };
  db.prepare = (sql: string) => {
    const stmt = prepare(sql);
    if (sql.includes('SELECT payload_hash FROM restore_atomic_commits')) {
      const first = stmt.first.bind(stmt);
      stmt.first = async () => { if (lost) { lost = false; throw new Error('marker temporarily unavailable'); } return first(); };
    }
    return stmt;
  };
  const fixture = workerFor(db, { clients: [{ id: 1, name: 'snapshot' }] }, ['clients']);
  fixture.env.IMAGES.get = async (key: string) => {
    if (!r2Available) throw new Error('R2 unavailable');
    return key === 'backups/restore-work/restore-test.json' ? { json: async () => ({ tables: { clients: [{ id: 1, name: 'snapshot' }] } }) } : null;
  };
  expect(await run(fixture)).toMatchObject({ status: 'running', error: 'RESTORE_COMMIT_UNCERTAIN', commit_started: true, commit_rows: 1 });
  expect(fixture.coordinator.getRestore()!.commit_payload_hash).toMatch(/^[a-f0-9]{64}$/);
  sqlite.exec("UPDATE clients SET name='later' WHERE id=1");
  r2Available = false;
  const retry = fixture.coordinator.claimRestore({ ...fixture.coordinator.getRestore()!, status: 'running' });
  await processClaimedRestoreJob(fixture.env, fixture.coordinator.actor, retry.job, retry.lease_token);
  expect(fixture.coordinator.getRestore()).toMatchObject({ status: 'ok', rows: 1 });
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'later' });
  sqlite.close();
});

it('does not reapply changed work when a commit marker is absent', async () => {
  const { hashCanonicalPayload } = await import('../lib/idempotency');
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO clients VALUES(1,'current'); CREATE TABLE restore_atomic_commits(job_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL);");
  const hash = await hashCanonicalPayload({ order: ['clients'], tables: { clients: [{ id: 1, name: 'original' }] } });
  const fixture = workerFor(dbFor(sqlite), { clients: [{ id: 1, name: 'changed' }] }, ['clients'], { commit_started: true, commit_payload_hash: hash, commit_rows: 1 });
  expect(await run(fixture)).toMatchObject({ status: 'running', error: 'RESTORE_COMMIT_UNCERTAIN' });
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'current' });
  sqlite.close();
});

it('preflights both row and UTF-8 byte limits using the atomic replacement bounds', async () => {
  const { assertAtomicRestoreSize } = await import('../lib/restoreAtomicReplacement');
  expect(() => assertAtomicRestoreSize(['clients'], { clients: [] })).not.toThrow();
  expect(() => assertAtomicRestoreSize(['clients'], { clients: Array.from({ length: 5001 }, (_, id) => ({ id })) })).toThrow('RESTORE_TOO_LARGE');
  expect(() => assertAtomicRestoreSize(['clients'], { clients: [{ name: 'é'.repeat(4 * 1024 * 1024) }] })).toThrow('RESTORE_TOO_LARGE');
});
