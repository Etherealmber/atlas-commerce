/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { readStagedRestorePreimage, restoreStagedReplacement } from '../lib/restoreStagedReplacement';
import { processClaimedRestoreJob } from '../lib/restoreJobProcessor';
import { createMemoryRestoreCoordinator } from './fixtures/memory-restore-coordinator';

// node:sqlite stand-in for D1: a batch is one transaction, as in D1.
function dbFor(sqlite: DatabaseSync, hooks: { failBatch?: (sqls: string[]) => boolean; failAfter?: (sql: string) => boolean } = {}) {
  const stmt = (sql: string) => ({ sql, args: [] as any[], bind(...args: any[]) { this.args = args; return this; },
    async first() { return sqlite.prepare(sql).get(...this.args) ?? null; },
    async all() { return { success: true, results: sqlite.prepare(sql).all(...this.args) }; },
    async run() { const r = sqlite.prepare(sql).run(...this.args); return { success: true, meta: { changes: Number(r.changes) } }; },
  });
  return {
    prepare: stmt,
    async batch(stmts: any[]) {
      if (hooks.failBatch?.(stmts.map(s => s.sql))) throw new Error('synthetic lost response');
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const s of stmts) {
          results.push(/^\s*(SELECT|PRAGMA table)/i.test(s.sql) ? await s.all() : await s.run());
          if (hooks.failAfter?.(s.sql)) throw new Error('synthetic D1 statement limit with private detail');
        }
        sqlite.exec('COMMIT'); return results;
      } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
  } as any;
}
const allowed = new Set(['clients', 'invoices']);
const schema = `CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT NOT NULL, tier TEXT DEFAULT 'standard');
  CREATE TABLE invoices(id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients(id));`;

it('publishes a large staged payload in one transaction and captures the previous rows', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec('PRAGMA foreign_keys=ON;' + schema);
  sqlite.exec(`WITH RECURSIVE s(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM s WHERE x < 6000) INSERT INTO clients(id, name) SELECT x, 'live ' || x FROM s; INSERT INTO invoices VALUES (1, 1);`);
  const db = dbFor(sqlite);
  // Mixed key sets keep column defaults for omitted columns and row order.
  const clients = [...Array.from({ length: 7000 }, (_, i) => ({ id: i + 1, name: `é archive ${i + 1}` })), { id: 7001, name: 'vip', tier: 'gold' }, { id: 7002, name: 'last' }];
  const tables = { clients, invoices: [{ id: 9, client_id: 7001 }] };
  expect(await restoreStagedReplacement(db, 'job-1', ['clients', 'invoices'], tables, allowed, { limits: { rows: 10000, bytes: 4 * 1024 * 1024 } })).toEqual({ rows: 7003, alreadyApplied: false });
  expect(sqlite.prepare('SELECT count(*) AS n FROM clients').get()).toMatchObject({ n: 7002 });
  expect(sqlite.prepare('SELECT * FROM clients WHERE id IN (1, 7001, 7002) ORDER BY id').all()).toEqual([
    { id: 1, name: 'é archive 1', tier: 'standard' }, { id: 7001, name: 'vip', tier: 'gold' }, { id: 7002, name: 'last', tier: 'standard' }]);
  expect(sqlite.prepare('SELECT count(*) AS n FROM restore_stage_rows').get()).toMatchObject({ n: 0 });
  const preimage = await readStagedRestorePreimage(db, 'job-1');
  expect(preimage.tables.clients).toHaveLength(6000);
  expect(preimage.tables.clients[5999]).toEqual({ id: 6000, name: 'live 6000', tier: 'standard' });
  expect(preimage.tables.invoices).toEqual([{ id: 1, client_id: 1 }]);
  expect(preimage.lossy_tables).toEqual([]);
  // A retry of the same job is recognised by its committed marker.
  expect(await restoreStagedReplacement(db, 'job-1', ['clients', 'invoices'], tables, allowed, { limits: { rows: 10000, bytes: 4 * 1024 * 1024 } })).toEqual({ rows: 7003, alreadyApplied: true });
  await expect(restoreStagedReplacement(db, 'job-1', ['clients'], { clients: [] }, allowed)).rejects.toThrow('RESTORE_JOB_CONFLICT');
});

it('rolls back live tables, the marker and the pre-image when publication fails', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec('PRAGMA foreign_keys=ON;' + schema + `INSERT INTO clients(id, name) VALUES (1, 'live'); INSERT INTO invoices VALUES (1, 1);`);
  const db = dbFor(sqlite);
  await expect(restoreStagedReplacement(db, 'bad', ['clients', 'invoices'], { clients: [{ id: 2, name: 'new' }], invoices: [{ id: 2, client_id: 404 }] }, allowed)).rejects.toThrow('RESTORE_FOREIGN_KEY_CONSTRAINT');
  await expect(restoreStagedReplacement(db, 'null', ['clients'], { clients: [{ id: 2, name: null }] }, allowed)).rejects.toThrow('RESTORE_BATCH_FAILED');
  expect(sqlite.prepare('SELECT id, name FROM clients').all()).toEqual([{ id: 1, name: 'live' }]);
  expect(sqlite.prepare('SELECT * FROM invoices').all()).toEqual([{ id: 1, client_id: 1 }]);
  for (const t of ['restore_atomic_commits', 'restore_stage_rows', 'restore_preimage_rows', 'restore_preimage_tables']) expect(sqlite.prepare(`SELECT count(*) AS n FROM ${t}`).get()).toMatchObject({ n: 0 });
});

it('refuses payloads and live data beyond the staged limits without writing', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec(schema + `INSERT INTO clients(id, name) VALUES (1, 'live'), (2, 'live'), (3, 'live');`);
  const db = dbFor(sqlite);
  const limits = { rows: 2, bytes: 1024 * 1024 };
  await expect(restoreStagedReplacement(db, 'big', ['clients'], { clients: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }, { id: 3, name: 'c' }] }, allowed, { limits })).rejects.toThrow('RESTORE_TOO_LARGE');
  await expect(restoreStagedReplacement(db, 'live-big', ['clients'], { clients: [{ id: 1, name: 'a' }] }, allowed, { limits })).rejects.toThrow('RESTORE_TOO_LARGE');
  await expect(restoreStagedReplacement(db, 'bytes', ['clients'], { clients: [{ id: 1, name: 'x'.repeat(2048) }] }, allowed, { limits: { rows: 10, bytes: 1024 } })).rejects.toThrow('RESTORE_TOO_LARGE');
  await expect(restoreStagedReplacement(db, 'surrogate', ['clients'], { clients: [{ id: 1, name: '\uD800' }] }, allowed)).rejects.toThrow('RESTORE_INVALID_TABLE');
  await expect(restoreStagedReplacement(db, 'security', ['app_users'], { app_users: [] }, new Set(['app_users']))).rejects.toThrow('RESTORE_SECURITY_TABLE_BLOCKED');
  expect(sqlite.prepare('SELECT count(*) AS n FROM clients').get()).toMatchObject({ n: 3 });
});

it('rejects tampered staging and treats a lost response by its committed marker', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec(schema + `INSERT INTO clients(id, name) VALUES (1, 'live');`);
  let tamper = true;
  const db = dbFor(sqlite, { failBatch: sqls => {
    if (tamper && sqls.some(s => s.includes('INSERT INTO restore_atomic_commits'))) { sqlite.exec(`UPDATE restore_stage_rows SET vals = '[1,"forgery"]'`); tamper = false; }
    return false;
  } });
  await expect(restoreStagedReplacement(db, 'tamper', ['clients'], { clients: [{ id: 1, name: 'genuine' }] }, allowed)).rejects.toThrow('RESTORE_BATCH_FAILED');
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'live' });

  // The transaction commits but its response is lost; the marker decides.
  const real = dbFor(sqlite);
  const lost = { ...real, async batch(stmts: any[]) { const r = await real.batch(stmts); if (stmts.some((s: any) => s.sql.includes('INSERT INTO restore_atomic_commits'))) throw new Error('lost'); return r; } };
  expect(await restoreStagedReplacement(lost, 'lost', ['clients'], { clients: [{ id: 1, name: 'restored' }] }, allowed)).toEqual({ rows: 1, alreadyApplied: true });
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'restored' });
});

it('rejects equal-length reordered staged values without publishing', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(schema + `INSERT INTO clients(id, name) VALUES (9, 'live');`);
  let tamper = true;
  const db = dbFor(sqlite, { failBatch: sqls => {
    if (tamper && sqls.some(s => s.includes('INSERT INTO restore_atomic_commits'))) {
      sqlite.exec(`UPDATE restore_stage_rows SET vals = CASE seq WHEN 0 THEN '[2,"b"]' ELSE '[1,"a"]' END`);
      tamper = false;
    }
    return false;
  } });
  await expect(restoreStagedReplacement(db, 'reordered', ['clients'], { clients: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }] }, allowed)).rejects.toThrow('RESTORE_BATCH_FAILED');
  expect(sqlite.prepare('SELECT id, name FROM clients').all()).toEqual([{ id: 9, name: 'live' }]);
});

it('round-trips large incompressible backups through gzip without stream deadlock', async () => {
  const { encryptBackupBody, decryptBackupBytes } = await import('../routes/backups');
  const env = { BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only' };
  const noise = Array.from({ length: 24 }, () => Array.from(crypto.getRandomValues(new Uint8Array(65536)), b => b.toString(16).padStart(2, '0')).join('')).join('');
  const plain = JSON.stringify({ app: 'atlas-commerce', tables: { noise: [{ v: noise }] } });
  const encrypted = await encryptBackupBody(env, plain);
  if (!encrypted.ok) throw new Error('encryption unavailable');
  expect(JSON.stringify(await decryptBackupBytes(env, encrypted.bytes))).toBe(plain);
}, 30000);

it('keeps a staged Rivet job running and its pre-image in D1 until export verification', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec(schema + `INSERT INTO clients(id, name) VALUES (1, 'live');`);
  const db = dbFor(sqlite);
  const workKey = 'backups/restore-work/staged-job.json';
  const objects = new Map<string, Uint8Array | string>([[workKey, JSON.stringify({ tables: { clients: [{ id: 2, name: 'restored' }] } })]]);
  let r2Down = true;
  const images = {
    get: async (key: string) => objects.has(key) ? {
      json: async () => JSON.parse(String(objects.get(key))),
      arrayBuffer: async () => { const value = objects.get(key)!; return typeof value === 'string' ? new TextEncoder().encode(value).buffer : value.slice().buffer; },
    } : null,
    put: async (key: string, value: Uint8Array) => { if (r2Down) throw new Error('R2 unavailable'); objects.set(key, value); },
    delete: async (key: string) => { objects.delete(key); },
  };
  const coordinator = createMemoryRestoreCoordinator();
  const task = coordinator.claimRestore({ id: 'staged-job', status: 'running', start: true, work_key: workKey, table_order: ['clients'], table_index: 0, restore_mode: 'staged', restore_scope: 'full' });
  const env: any = { DB: db, IMAGES: images, BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only' };
  await processClaimedRestoreJob(env, coordinator.actor, task.job, task.lease_token);
  expect(coordinator.getRestore()).toMatchObject({ status: 'running', error: 'RESTORE_SAFETY_EXPORT_PENDING', commit_started: true });
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'restored' });
  expect(sqlite.prepare('SELECT count(*) AS n FROM restore_preimage_rows').get()).toMatchObject({ n: 1 });
  expect(await coordinator.actor.reserveRestore({ id: 'next', status: 'running' })).toMatchObject({ ok: false, code: 'RESTORE_BUSY_OR_FINISHED' });

  r2Down = false;
  const retry = coordinator.claimRestore({ ...coordinator.getRestore()!, status: 'running' });
  await processClaimedRestoreJob(env, coordinator.actor, retry.job, retry.lease_token);
  const job = coordinator.getRestore()!;
  expect(job).toMatchObject({ status: 'ok', safety_exported: true, safety_key: 'backups/pre-revert/atlas-prerevert-staged-staged-job.abk' });
  expect(sqlite.prepare('SELECT count(*) AS n FROM restore_preimage_rows').get()).toMatchObject({ n: 0 });
  const { decryptBackupBytes } = await import('../routes/backups');
  const exported = await decryptBackupBytes({ BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only' }, objects.get(job.safety_key!) as Uint8Array);
  expect(exported.tables.clients).toEqual([{ id: 1, name: 'live', tier: 'standard' }]);
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'restored' });
  sqlite.close();
});

it('accepts an empty table absent from an old snapshot, but rejects a concurrent row', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(schema + `INSERT INTO clients(id, name) VALUES (1, 'live');`);
  const tables = { clients: [{ id: 1, name: 'backup' }] };
  const db = dbFor(sqlite);
  expect(await restoreStagedReplacement(db, 'empty-new', ['clients'], tables, allowed, { absent: ['invoices'] })).toMatchObject({ alreadyApplied: false });
  sqlite.exec("UPDATE clients SET name='current';");
  let insert = true;
  const racing = dbFor(sqlite, { failBatch: sqls => {
    if (insert && sqls.some(s => s.includes('INSERT INTO restore_atomic_commits'))) {
      sqlite.exec('INSERT INTO invoices VALUES(9, 1)'); insert = false;
    }
    return false;
  } });
  await expect(restoreStagedReplacement(racing, 'racing-new', ['clients'], tables, allowed, { absent: ['invoices'] })).rejects.toThrow('RESTORE_BATCH_FAILED');
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'current' });
  expect(sqlite.prepare('SELECT * FROM invoices').all()).toEqual([{ id: 9, client_id: 1 }]);
  expect(sqlite.prepare("SELECT count(*) AS n FROM restore_atomic_commits WHERE job_id='racing-new'").get()).toMatchObject({ n: 0 });
  sqlite.close();
});


it('rolls back a staged publication when a simulated batch limit interrupts after deletion', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON;' + schema + `INSERT INTO clients(id,name) VALUES(1,'live'); INSERT INTO invoices VALUES(1,1);`);
  const db = dbFor(sqlite, { failAfter: sql => sql === 'DELETE FROM "clients"' });
  await expect(restoreStagedReplacement(db, 'limited', ['clients', 'invoices'], {
    clients: [{ id: 2, name: 'archive' }], invoices: [{ id: 2, client_id: 2 }],
  }, allowed)).rejects.toThrow(/^RESTORE_BATCH_FAILED$/);
  expect(sqlite.prepare('SELECT id,name FROM clients').all()).toEqual([{ id: 1, name: 'live' }]);
  expect(sqlite.prepare('SELECT * FROM invoices').all()).toEqual([{ id: 1, client_id: 1 }]);
  for (const t of ['restore_atomic_commits', 'restore_stage_rows', 'restore_preimage_rows', 'restore_preimage_tables'])
    expect(sqlite.prepare(`SELECT count(*) AS n FROM ${t}`).get()).toMatchObject({ n: 0 });
});

it('rejects a selected-table DDL change between staging and publication', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec(schema + `INSERT INTO clients(id,name) VALUES(1,'live');`);
  let changed = false;
  const db = dbFor(sqlite, { failBatch: sqls => {
    if (!changed && sqls.some(sql => sql.includes('INSERT INTO restore_atomic_commits'))) {
      sqlite.exec('ALTER TABLE clients ADD COLUMN new_field TEXT'); changed = true;
    }
    return false;
  } });
  await expect(restoreStagedReplacement(db, 'drift', ['clients'], { clients: [{ id: 2, name: 'archive' }] }, allowed)).rejects.toThrow(/^RESTORE_BATCH_FAILED$/);
  expect(sqlite.prepare('SELECT id,name FROM clients').all()).toEqual([{ id: 1, name: 'live' }]);
  expect(sqlite.prepare('SELECT count(*) AS n FROM restore_atomic_commits').get()).toMatchObject({ n: 0 });
});

it('accepts 400 staged key-shape runs and rejects 401 before staging rows', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec(schema + `INSERT INTO clients(id,name) VALUES(1,'live');`);
  const db = dbFor(sqlite);
  const rows = Array.from({ length: 401 }, (_, i) => i % 2 ? { id: i + 1, name: `row-${i}`, tier: 'x' } : { id: i + 1, name: `row-${i}` });
  await expect(restoreStagedReplacement(db, 'too-many-runs', ['clients'], { clients: rows }, allowed)).rejects.toThrow(/^RESTORE_TOO_LARGE$/);
  expect(sqlite.prepare('SELECT id,name FROM clients').all()).toEqual([{ id: 1, name: 'live' }]);
  expect(sqlite.prepare('SELECT count(*) AS n FROM restore_stage_rows').get()).toMatchObject({ n: 0 });
  expect(await restoreStagedReplacement(db, 'limit-runs', ['clients'], { clients: rows.slice(0, 400) }, allowed)).toEqual({ rows: 400, alreadyApplied: false });
  expect(sqlite.prepare('SELECT count(*) AS n FROM clients').get()).toMatchObject({ n: 400 });
});

it('rejects a delete trigger added after staging without applying its side effects', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(schema + `CREATE TABLE unrelated(id INTEGER PRIMARY KEY); INSERT INTO unrelated VALUES(1); INSERT INTO clients(id,name) VALUES(1,'live');`);
  let changed = false;
  const db = dbFor(sqlite, { failBatch: sqls => {
    if (!changed && sqls.some(sql => sql.includes('INSERT INTO restore_atomic_commits'))) {
      sqlite.exec('CREATE TRIGGER unexpected_delete AFTER DELETE ON clients BEGIN DELETE FROM unrelated; END'); changed = true;
    }
    return false;
  } });
  await expect(restoreStagedReplacement(db, 'trigger-drift', ['clients'], { clients: [{ id: 2, name: 'archive' }] }, allowed)).rejects.toThrow(/^RESTORE_BATCH_FAILED$/);
  expect(sqlite.prepare('SELECT id,name FROM clients').all()).toEqual([{ id: 1, name: 'live' }]);
  expect(sqlite.prepare('SELECT * FROM unrelated').all()).toEqual([{ id: 1 }]);
  expect(sqlite.prepare('SELECT count(*) AS n FROM restore_atomic_commits').get()).toMatchObject({ n: 0 });
});

it('reports an uncertain commit if the publication response and marker read are both lost', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec(schema + `INSERT INTO clients(id,name) VALUES(1,'live');`);
  const real = dbFor(sqlite); let markerReads = 0;
  const db = {
    ...real,
    prepare(sql: string) {
      const stmt = real.prepare(sql);
      if (sql.startsWith('SELECT payload_hash FROM restore_atomic_commits')) {
        const original = stmt.first.bind(stmt);
        stmt.first = async () => { if (++markerReads > 1) throw new Error('synthetic marker read outage'); return original(); };
      }
      return stmt;
    },
    async batch(stmts: any[]) {
      const result = await real.batch(stmts);
      if (stmts.some((stmt: any) => stmt.sql.includes('INSERT INTO restore_atomic_commits'))) throw new Error('synthetic lost response');
      return result;
    },
  };
  await expect(restoreStagedReplacement(db, 'uncertain', ['clients'], { clients: [{ id: 2, name: 'restored' }] }, allowed)).rejects.toThrow(/^RESTORE_COMMIT_UNCERTAIN$/);
  expect(sqlite.prepare('SELECT id,name FROM clients').all()).toEqual([{ id: 2, name: 'restored' }]);
  expect(sqlite.prepare('SELECT count(*) AS n FROM restore_atomic_commits').get()).toMatchObject({ n: 1 });
  expect(sqlite.prepare('SELECT count(*) AS n FROM restore_preimage_rows').get()).toMatchObject({ n: 1 });
  expect(sqlite.prepare('SELECT count(*) AS n FROM restore_stage_rows').get()).toMatchObject({ n: 1 });
  sqlite.close();
});

it('enforces the staged per-row UTF-8 byte limit independently of aggregate limits', async () => {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec(schema + `INSERT INTO clients(id,name) VALUES(1,'live');`);
  const db = dbFor(sqlite);
  // Staging serializes values as [id,name], including JSON punctuation.
  const maxText = 512 * 1024 - new TextEncoder().encode(JSON.stringify([1, ''])).length;
  const limits = { rows: 2, bytes: 2 * 1024 * 1024 };
  await expect(restoreStagedReplacement(db, 'row-too-large', ['clients'], { clients: [{ id: 1, name: 'x'.repeat(maxText + 1) }] }, allowed, { limits })).rejects.toThrow('RESTORE_TOO_LARGE');
  expect(sqlite.prepare('SELECT name FROM clients').get()).toMatchObject({ name: 'live' });
  expect(await restoreStagedReplacement(db, 'row-limit', ['clients'], { clients: [{ id: 1, name: 'x'.repeat(maxText) }] }, allowed, { limits })).toEqual({ rows: 1, alreadyApplied: false });
  expect(sqlite.prepare('SELECT length(name) AS n FROM clients').get()).toMatchObject({ n: maxText });
  sqlite.close();
});
