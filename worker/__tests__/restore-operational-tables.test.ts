/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import * as backupRoutes from '../routes/backups';
import { fixtureRestoreEvidence } from './fixtures/restore-guard-evidence';
import { RestoreHub } from '../durable/RestoreHub';

function dbFor(sqlite: DatabaseSync) {
  return {
    sqlite,
    prepare(sql: string) { return { args: [] as any[], bind(...args: any[]) { this.args = args; return this; },
      async first() { return sqlite.prepare(sql).get(...this.args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...this.args) }; },
      async run() { const r = sqlite.prepare(sql).run(...this.args); return { success: true, meta: { changes: Number(r.changes) } }; },
    }; },
    async batch(stmts: any[]) { sqlite.exec('BEGIN'); try { const results=[]; for (const stmt of stmts) results.push(await stmt.run()); sqlite.exec('COMMIT'); return results; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } },
  };
}
function hubFor(db: any, tables: any, order: string[], extra: any = {}) {
  vi.spyOn(backupRoutes, 'readPreRestoreBackupEvidence').mockImplementation(async () => fixtureRestoreEvidence(db.sqlite, order));
  const store = new Map<string, any>([['job', { id: 'restore-test', status: 'running', start: true, work_key: 'work', table_order: order, table_index: 0, ...extra }]]);
  const state = { blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(), storage: { get: async (key: string) => store.get(key), put: async (key: string, value: any) => { store.set(key, value); }, setAlarm: async () => {}, deleteAlarm: async () => {} } };
  const hub = new RestoreHub(state as any, { DB: db, IMAGES: { get: async () => ({ json: async () => ({ tables }) }), delete: async () => {} } } as any);
  return { hub, store };
}

it('creates lazy bank and receipt schemas before restoring selected tables', async () => {
  const sqlite = new DatabaseSync(':memory:'); const db = dbFor(sqlite);
  const order = ['bank_statement_matches', 'bank_statement_match_events', 'bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals'];
  const tables = { bank_statement_matches: [{ id: 1, statement_hash: 'a', row_index: 0, expense_id: 1, statement_date: '2026-01-01', cents: -100, currency: 'MAD', description_hash: 'x', ledger_created_at: '', created_by: 'x', operation_id: 'a' }],
    bank_statement_match_events: [], bill_receipt_operations: [], bill_receipt_lines: [], bill_receipt_reversals: [] };
  const { hub, store } = hubFor(db, tables, order); await hub.alarm();
  expect(store.get('job').status).toBe('ok');
  expect(sqlite.prepare('SELECT count(*) AS n FROM bank_statement_matches').get()).toMatchObject({ n: 1 });
  for (const table of order.slice(1)) expect(sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toMatchObject({ n: 0 });
});

it('rolls back all tables if a later table has a bad row', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("CREATE TABLE products(id INTEGER PRIMARY KEY, name TEXT NOT NULL); INSERT INTO products VALUES(1, 'original'); CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT NOT NULL); INSERT INTO clients VALUES(2, 'untouched');");
  const { hub, store } = hubFor(dbFor(sqlite), { products: [{ id: 3, name: 'new' }], clients: [{ id: 4, name: null }] }, ['products','clients']);
  await hub.alarm();
  expect(store.get('job')).toMatchObject({ status: 'failed', error: 'RESTORE_BATCH_FAILED' });
  expect(sqlite.prepare('SELECT * FROM products').all()).toEqual([expect.objectContaining({ id: 1, name: 'original' })]);
  expect(sqlite.prepare('SELECT * FROM clients').all()).toEqual([expect.objectContaining({ id: 2, name: 'untouched' })]);
  expect(sqlite.prepare('SELECT count(*) AS n FROM restore_atomic_commits').get()).toMatchObject({ n: 0 });
});

it('clears explicitly empty tables and leaves absent tables alone', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE products(id INTEGER PRIMARY KEY); INSERT INTO products VALUES(1); CREATE TABLE clients(id INTEGER PRIMARY KEY); INSERT INTO clients VALUES(2);');
  const { hub, store } = hubFor(dbFor(sqlite), { products: [] }, ['products']); await hub.alarm();
  expect(store.get('job').status).toBe('ok');
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM products').get()).toMatchObject({ n: 0 });
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM clients').get()).toMatchObject({ n: 1 });
});

it('rejects absent tables and legacy partially completed jobs before replacement', async () => {
  for (const legacy of [false, true]) {
    const sqlite = new DatabaseSync(':memory:'); sqlite.exec('CREATE TABLE products(id INTEGER PRIMARY KEY); INSERT INTO products VALUES(1);');
    const { hub, store } = hubFor(dbFor(sqlite), {}, ['products'], legacy ? { table_index: 1 } : {}); await hub.alarm();
    expect(store.get('job')).toMatchObject({ status: 'failed', error: legacy ? 'RESTORE_LEGACY_PARTIAL' : 'RESTORE_TABLE_MISSING' });
    expect(sqlite.prepare('SELECT count(*) AS n FROM products').get()).toMatchObject({ n: 1 });
  }
});

it('retries an already committed job without overwriting subsequent writes', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec("CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO clients VALUES(1,'old');");
  const db = dbFor(sqlite), batch = db.batch.bind(db); let loseResponse = true;
  db.batch = async stmts => { const result = await batch(stmts); if (loseResponse) { loseResponse = false; throw new Error('connection lost after commit'); } return result; };
  const { hub, store } = hubFor(db, { clients: [{ id: 1, name: 'snapshot' }] }, ['clients']);
  await hub.alarm(); expect(store.get('job').status).toBe('ok');
  sqlite.exec("UPDATE clients SET name='after restore' WHERE id=1");
  store.set('job', { id: 'restore-test', status: 'running', start: true, work_key: 'work', table_order: ['clients'], table_index: 0 });
  await hub.alarm(); expect(store.get('job').status).toBe('ok');
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'after restore' });
});

it('rejects an incomplete replacement if receipt history exists at transaction time', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec('CREATE TABLE products(id INTEGER PRIMARY KEY); INSERT INTO products VALUES(1);');
  const db = dbFor(sqlite); const { ensureBillReceiptOperations } = await import('../lib/billReceiptAtomic'); await ensureBillReceiptOperations(db as unknown as D1Database);
  sqlite.exec("INSERT INTO bill_receipt_operations(operation_id,request_hash,bill_id) VALUES('op','hash',1)");
  const { hub, store } = hubFor(db, { products: [{ id: 2 }] }, ['products']); await hub.alarm();
  expect(store.get('job')).toMatchObject({ status: 'failed', error: 'RESTORE_BATCH_FAILED' });
  expect(sqlite.prepare('SELECT * FROM products').all()).toEqual([expect.objectContaining({ id: 1 })]);
  expect(sqlite.prepare('SELECT operation_id FROM bill_receipt_operations').get()).toMatchObject({ operation_id: 'op' });
});

it('rejects oversized and incomplete receipt snapshots before any replacement', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY); INSERT INTO clients VALUES(1);');
  const db = dbFor(sqlite);
  const tooBig = hubFor(db, { clients: Array.from({ length: 5001 }, (_, id) => ({ id: id + 2 })) }, ['clients']);
  await tooBig.hub.alarm(); expect(tooBig.store.get('job')).toMatchObject({ status: 'failed', error: 'RESTORE_TOO_LARGE' });
  expect(sqlite.prepare('SELECT id FROM clients').get()).toMatchObject({ id: 1 });
  const incomplete = hubFor(db, { bill_receipt_operations: [{ operation_id: 'a' }] }, ['bill_receipt_operations']);
  await incomplete.hub.alarm(); expect(incomplete.store.get('job')).toMatchObject({ status: 'failed', error: 'RESTORE_RECEIPT_GROUP_INCOMPLETE' });
});

it('rolls back all selected tables when a deferred foreign key fails at commit', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE clients(id INTEGER PRIMARY KEY); CREATE TABLE invoices(id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients(id)); INSERT INTO clients VALUES(1); INSERT INTO invoices VALUES(1,1);");
  const { hub, store } = hubFor(dbFor(sqlite), { clients: [{ id: 2 }], invoices: [{ id: 3, client_id: 99 }] }, ['clients', 'invoices']);
  await hub.alarm(); expect(store.get('job')).toMatchObject({ status: 'failed', error: 'RESTORE_FOREIGN_KEY_CONSTRAINT' });
  expect(sqlite.prepare('SELECT id FROM clients').get()).toMatchObject({ id: 1 });
  expect(sqlite.prepare('SELECT client_id FROM invoices').get()).toMatchObject({ client_id: 1 });
});

it('prevents a competing job and refuses cancellation when a commit is uncertain', async () => {
  const sqlite = new DatabaseSync(':memory:'); const db = dbFor(sqlite);
  const { hub, store } = hubFor(db, {}, [], { commit_started: true, error: 'RESTORE_COMMIT_UNCERTAIN' });
  const competing = await hub.fetch(new Request('https://hub/job', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'other', status: 'running' }) }));
  expect(competing.status).toBe(409);
  const cancel = await hub.fetch(new Request('https://hub/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'restore-test' }) }));
  expect(cancel.status).toBe(409);
  for (const [path, method, body] of [
    ['/job', 'PUT', { id: 'restore-test', status: 'failed', start: false, commit_started: false }],
    ['/start', 'POST', { id: 'restore-test', status: 'running', start: true, work_key: 'other' }],
    ['/', 'DELETE', undefined],
  ] as const) {
    const response = await hub.fetch(new Request(`https://hub${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }));
    expect(response.status).toBe(409);
  }
  expect(store.get('job')).toMatchObject({ id: 'restore-test', status: 'running', start: true, work_key: 'work', commit_started: true, error: 'RESTORE_COMMIT_UNCERTAIN' });
  store.set('job', { ...store.get('job'), status: 'failed' });
  expect((await hub.fetch(new Request('https://hub/job', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'other', status: 'running' }) }))).status).toBe(409);
  expect((await hub.fetch(new Request('https://hub/', { method: 'DELETE' }))).status).toBe(409);
});

it('keeps an unreadable commit outcome uncertain, then checks its marker without replaying', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec("CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO clients VALUES(1,'old');");
  const db = dbFor(sqlite), batch = db.batch.bind(db), prepare = db.prepare.bind(db); let lost = false;
  db.batch = async stmts => { await batch(stmts); lost = true; throw new Error('response lost'); };
  db.prepare = (sql: string) => {
    const stmt = prepare(sql);
    if (sql.includes('SELECT payload_hash FROM restore_atomic_commits')) {
      const first = stmt.first.bind(stmt);
      stmt.first = async () => { if (lost) { lost = false; throw new Error('marker unavailable'); } return first(); };
    }
    return stmt;
  };
  const { hub, store } = hubFor(db, { clients: [{ id: 1, name: 'snapshot' }] }, ['clients']);
  await hub.alarm(); expect(store.get('job')).toMatchObject({ status: 'running', error: 'RESTORE_COMMIT_UNCERTAIN', commit_started: true });
  sqlite.exec("UPDATE clients SET name='later' WHERE id=1");
  await hub.alarm(); expect(store.get('job').status).toBe('ok');
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'later' });
});

it('does not execute an unstarted bootstrap job when an old alarm fires', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY); INSERT INTO clients VALUES(1);');
  const { hub, store } = hubFor(dbFor(sqlite), { clients: [] }, ['clients'], { start: false });
  await hub.alarm();
  expect(store.get('job')).toMatchObject({ status: 'running', start: false });
  expect(sqlite.prepare('SELECT count(*) AS n FROM clients').get()).toMatchObject({ n: 1 });
});

it('rejects triggers and cascades that could alter unselected tables', async () => {
  for (const risk of ['trigger', 'cascade']) {
    const sqlite = new DatabaseSync(':memory:'); sqlite.exec(`PRAGMA foreign_keys=ON; CREATE TABLE clients(id INTEGER PRIMARY KEY); INSERT INTO clients VALUES(1); CREATE TABLE private_data(id INTEGER PRIMARY KEY, client_id INTEGER ${risk === 'cascade' ? 'REFERENCES clients(id) ON DELETE CASCADE' : ''}); INSERT INTO private_data VALUES(1,1);`);
    if (risk === 'trigger') sqlite.exec('CREATE TRIGGER client_delete AFTER DELETE ON clients BEGIN DELETE FROM private_data; END');
    const { hub, store } = hubFor(dbFor(sqlite), { clients: [{ id: 2 }] }, ['clients']);
    await hub.alarm(); expect(store.get('job')).toMatchObject({ status: 'failed', error: 'RESTORE_BATCH_FAILED' });
    expect(sqlite.prepare('SELECT id FROM clients').get()).toMatchObject({ id: 1 });
    expect(sqlite.prepare('SELECT id FROM private_data').get()).toMatchObject({ id: 1 });
  }
});


it('does not let stale bootstrap updates rewrite an accepted restore before commit', async () => {
  const sqlite = new DatabaseSync(':memory:'); const { hub, store } = hubFor(dbFor(sqlite), {}, []);
  const stale = await hub.fetch(new Request('https://hub/job', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'restore-test', status: 'failed', start: false }) }));
  expect(stale.status).toBe(409);
  expect(store.get('job')).toMatchObject({ status: 'running', start: true, work_key: 'work' });
  const remove = await hub.fetch(new Request('https://hub/', { method: 'DELETE' }));
  expect(remove.status).toBe(409);
  expect(store.get('job')).toMatchObject({ status: 'running', start: true });
});

it('repairs an accepted start if its alarm could not be persisted', async () => {
  const store = new Map<string, any>(); let alarmCalls = 0;
  const storage = { get: async (k: string) => store.get(k), put: async (k: string, v: any) => { store.set(k, v); },
    setAlarm: async () => { if (++alarmCalls === 1) throw new Error('alarm unavailable'); }, deleteAlarm: async () => {} };
  const hub = new RestoreHub({ storage, blockConcurrencyWhile: async (fn: () => Promise<void>) => fn() } as any, {} as any);
  const req = () => new Request('https://hub/start', { method: 'PUT', body: JSON.stringify({ id: 'job', status: 'running', start: true, work_key: 'original' }) });
  await expect(hub.fetch(req())).rejects.toThrow('alarm unavailable');
  const retry = await hub.fetch(req());
  expect(retry.status).toBe(200); expect(alarmCalls).toBe(2);
  expect(store.get('job')).toMatchObject({ id: 'job', start: true, work_key: 'original' });
});

it('reads cancellation body before checking whether commit has started', async () => {
  const sqlite = new DatabaseSync(':memory:'); const { hub, store } = hubFor(dbFor(sqlite), {}, []);
  const request = new Request('https://hub/cancel', { method: 'POST', body: '{}' });
  request.json = async () => { store.set('job', { ...store.get('job'), commit_started: true }); return {}; };
  expect((await hub.fetch(request)).status).toBe(409);
  expect(store.get('job')).toMatchObject({ status: 'running', commit_started: true });
});

it('rearms a commit-uncertain job when the work object cannot be read', async () => {
  const sqlite = new DatabaseSync(':memory:'); const store = new Map<string, any>([['job', { id: 'uncertain', status: 'running', start: true, commit_started: true, work_key: 'work' }]]); let alarms = 0;
  const state = { blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(), storage: { get: async (k: string) => store.get(k), put: async (k: string, v: any) => { store.set(k, v); }, setAlarm: async () => { alarms++; } } };
  const hub = new RestoreHub(state as any, { DB: dbFor(sqlite), IMAGES: { get: async () => { throw new Error('R2 unavailable'); } } } as any);
  await hub.alarm(); expect(alarms).toBe(1); expect(store.get('job')).toMatchObject({ status: 'running', error: 'RESTORE_COMMIT_UNCERTAIN' });
});

it('resolves an uncertain committed restore using hub-owned marker evidence when R2 is unavailable', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec("CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO clients VALUES(1,'old');");
  const db = dbFor(sqlite), batch = db.batch.bind(db), prepare = db.prepare.bind(db); let lost = false; let r2Available = true; let alarms = 0;
  db.batch = async stmts => { await batch(stmts); lost = true; throw new Error('lost batch response'); };
  db.prepare = (sql: string) => { const stmt = prepare(sql); if (sql.includes('SELECT payload_hash FROM restore_atomic_commits')) { const first = stmt.first.bind(stmt); stmt.first = async () => { if (lost) { lost = false; throw new Error('marker temporarily unavailable'); } return first(); }; } return stmt; };
  vi.spyOn(backupRoutes, 'readPreRestoreBackupEvidence').mockImplementation(async () => fixtureRestoreEvidence(sqlite, ['clients']));
  const store = new Map<string, any>([['job', { id: 'marker-only', status: 'running', start: true, work_key: 'work', table_order: ['clients'], table_index: 0 }]]);
  const state = { blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(), storage: { get: async (k: string) => store.get(k), put: async (k: string, v: any) => { store.set(k, v); }, setAlarm: async () => { alarms++; }, deleteAlarm: async () => {} } };
  const hub = new RestoreHub(state as any, { DB: db, IMAGES: { get: async () => { if (!r2Available) throw new Error('R2 unavailable'); return { json: async () => ({ tables: { clients: [{ id: 1, name: 'snapshot' }] } }) }; }, delete: async () => {} } } as any);
  await hub.alarm();
  expect(store.get('job')).toMatchObject({ status: 'running', commit_started: true, error: 'RESTORE_COMMIT_UNCERTAIN', commit_rows: 1 });
  expect(store.get('job').commit_payload_hash).toMatch(/^[a-f0-9]{64}$/);
  sqlite.exec("UPDATE clients SET name='later' WHERE id=1"); r2Available = false;
  await hub.alarm();
  expect(store.get('job')).toMatchObject({ status: 'ok', rows: 1 });
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'later' });
  expect(alarms).toBeGreaterThan(0);
});

it('does not reapply changed work when a commit marker is absent', async () => {
  const { hashCanonicalPayload } = await import('../lib/idempotency');
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec("CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO clients VALUES(1,'current'); CREATE TABLE restore_atomic_commits(job_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL);");
  const hash = await hashCanonicalPayload({ order: ['clients'], tables: { clients: [{ id: 1, name: 'original' }] } });
  const { hub, store } = hubFor(dbFor(sqlite), { clients: [{ id: 1, name: 'changed' }] }, ['clients'], { commit_started: true, commit_payload_hash: hash, commit_rows: 1 });
  await hub.alarm();
  expect(store.get('job')).toMatchObject({ status: 'running', error: 'RESTORE_COMMIT_UNCERTAIN' });
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'current' });
});

it('expires only unstarted reservations and fences a stale worker even after a later job finishes', async () => {
  const clock = vi.spyOn(Date, 'now'); clock.mockReturnValue(1_000_000);
  try {
    const sqlite = new DatabaseSync(':memory:'); const { hub, store } = hubFor(dbFor(sqlite), {}, [], { status: 'ok', start: false });
    const send = (path: string, body: object) => hub.fetch(new Request(`https://hub${path}`, { method: 'PUT', body: JSON.stringify(body) }));
    const reserved = await send('/reserve', { id: 'lease-a', status: 'running', reservation_required: true });
    expect(reserved.status).toBe(200);
    const expires = store.get('job').reservation_expires_at;
    expect(expires).toBeGreaterThan(Date.now());
    expect((await send('/reserve', { id: 'lease-b', status: 'running', reservation_required: true })).status).toBe(409);
    clock.mockReturnValue(expires + 1);
    await hub.alarm();
    expect(store.get('job')).toMatchObject({ id: 'lease-a', status: 'failed', error: 'RESTORE_RESERVATION_EXPIRED' });
    expect((await send('/reserve', { id: 'lease-b', status: 'running', reservation_required: true })).status).toBe(200);
    expect((await send('/start', { id: 'lease-a', status: 'running', start: true, reservation_required: true })).status).toBe(409);
    store.set('job', { ...store.get('job'), status: 'ok' });
    expect((await send('/job', { id: 'lease-a', status: 'running', reservation_required: true })).status).toBe(409);
    expect((await send('/start', { id: 'lease-a', status: 'running', start: true, reservation_required: true })).status).toBe(409);
  } finally { clock.mockRestore(); }
});

it('never expires a reservation once a start or commit may have occurred', async () => {
  const sqlite = new DatabaseSync(':memory:'); const { hub, store } = hubFor(dbFor(sqlite), {}, [], { reservation_required: true, reservation_expires_at: 1, commit_started: true, error: 'RESTORE_COMMIT_UNCERTAIN' });
  const res = await hub.fetch(new Request('https://hub/reserve', { method: 'PUT', body: JSON.stringify({ id: 'new', status: 'running', reservation_required: true }) }));
  expect(res.status).toBe(409);
  expect(store.get('job')).toMatchObject({ id: 'restore-test', commit_started: true, error: 'RESTORE_COMMIT_UNCERTAIN' });
});

it('preflights both row and UTF-8 byte limits using the atomic replacement bounds', async () => {
  const { assertAtomicRestoreSize } = await import('../lib/restoreAtomicReplacement');
  expect(() => assertAtomicRestoreSize(['clients'], { clients: [] })).not.toThrow();
  expect(() => assertAtomicRestoreSize(['clients'], { clients: Array.from({ length: 5001 }, (_, id) => ({ id })) })).toThrow('RESTORE_TOO_LARGE');
  expect(() => assertAtomicRestoreSize(['clients'], { clients: [{ name: 'é'.repeat(4 * 1024 * 1024) }] })).toThrow('RESTORE_TOO_LARGE');
});
