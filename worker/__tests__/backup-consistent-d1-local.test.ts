import { expect, it, vi } from 'vitest';

// Existing fixture tests model backup contents; a separate workerd suite
// exercises real publication-gate arbitration and uncertain writes.
vi.mock('../lib/backupPublicationGate', () => ({
  ensureBackupPublicationGate: async () => {}, acquireBackupPublicationGate: async () => {}, releaseBackupPublicationGate: async () => {},
}));
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { createPreRestoreBackup, decryptBackupBytes, runDailyBackup } from '../routes/backups';

it('captures selected D1 tables and tombstones together before later writes', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec(`CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT);\nCREATE TABLE invoices(id INTEGER PRIMARY KEY, client_id INTEGER);\nCREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nCREATE TABLE app_config(key TEXT PRIMARY KEY, value TEXT);\nINSERT INTO clients VALUES (1, 'old');\nINSERT INTO invoices VALUES (1, 1);\nINSERT INTO app_users VALUES (1, 'deleted'), (2, 'active');\nINSERT INTO app_config VALUES ('deleted_accounts_tombstones', '["deleted"]');`);
    const store = new Map<string, Uint8Array>(); let calls = 0;
    const env = { BACKUP_ENCRYPTION_KEY: 'snapshot-test', DB: {
      prepare: (sql: string) => db.prepare(sql),
      batch: async (stmts: any[]) => {
        calls++;
        const results = await db.batch(stmts);
        await db.batch([db.prepare("UPDATE clients SET name='new' WHERE id=1"), db.prepare('UPDATE invoices SET client_id=2 WHERE id=1')]);
        return results;
      },
    }, IMAGES: {
      put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
      list: async () => ({ objects: [], truncated: false }),
    } };
    const result = await runDailyBackup(env, { forceFull: true, consistent: true });
    expect(result.ok).toBe(true);
    expect(calls).toBe(1);
    const payload = await decryptBackupBytes(env, store.get('backups/latest.abk')!);
    expect(payload.tables.clients).toEqual([{ id: 1, name: 'old' }]);
    expect(payload.tables.invoices).toEqual([{ id: 1, client_id: 1 }]);
    expect(payload.tables.app_users).toEqual([{ id: 2, username: 'active' }]);
  } finally { await mf.dispose(); }
}, 30000);

it.each(['schema', 'oversized', 'bytes', 'tombstones', 'batch-error'] as const)('does not publish a %s consistent capture', async fault => {
  const names = ['clients', 'app_config'];
  const store = new Map<string, Uint8Array>(); const old = new Uint8Array([4]); store.set('backups/latest.abk', old);
  const db = {
    prepare(sql: string) { return { sql, bind() { return this; }, async all() { return { results: names.map(name => ({ name })) }; } }; },
    async batch(stmts: { sql: string }[]) {
      if (fault === 'batch-error') throw new Error('unavailable');
      return stmts.map(stmt => ({ success: true, results: stmt.sql.includes('sqlite_master')
        ? [...names, ...(fault === 'schema' ? ['products'] : [])].map(name => ({ name }))
        : stmt.sql.includes('FROM clients') && fault === 'oversized' ? Array.from({ length: 5001 }, (_, id) => ({ id }))
          : stmt.sql.includes('FROM clients') && fault === 'bytes' ? [{ id: 1, value: 'x'.repeat(8 * 1024 * 1024) }]
          : stmt.sql.includes('FROM app_config') && fault === 'tombstones' ? [{ key: 'deleted_accounts_tombstones', value: '{bad' }] : [] }));
    },
  };
  const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'snapshot-test', IMAGES: {
    put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
    list: async () => ({ objects: [], truncated: false }),
  } };
  const failure = await runDailyBackup(env, { forceFull: true, consistent: true });
  expect(failure.ok).toBe(false);
  expect(failure.failure_reason).toBe({
    schema: 'snapshot_schema_changed',
    oversized: 'snapshot_row_limit',
    bytes: 'snapshot_size_limit',
    tombstones: 'tombstones_invalid',
    'batch-error': 'database_read_failed',
  }[fault]);
  expect(store.size).toBe(1);
  expect(store.get('backups/latest.abk')).toBe(old);
});


it('isolates each verified recovery copy from latest and incremental backup objects', async () => {
  const original = new Map<string, Uint8Array>([
    ['backups/latest.abk', new Uint8Array([1])],
    ['backups/v5/index.abk', new Uint8Array([2])],
    ['backups/v5/tables/clients.abk', new Uint8Array([3])],
  ]);
  const store = new Map(original); let corrupt = false; let substitute: Uint8Array | null = null; let name = 'current';
  const db = {
    prepare(sql: string) { return { sql, bind() { return this; }, async all() { return { results: sql.includes('sqlite_master') ? [{ name: 'clients', sql: 'CREATE TABLE clients(id INTEGER, name TEXT)' }] : sql.includes('pragma_table_xinfo') ? [{ name: 'id', hidden: 0 }, { name: 'name', hidden: 0 }] : sql.includes(' AS typed FROM') ? [{ typed: JSON.stringify([['integer', '1'], ['text', Buffer.from(name).toString('hex').toUpperCase()]]) }] : [{ id: 1, name }] }; } }; },
    async batch(stmts: { all(): Promise<any> }[]) { return Promise.all(stmts.map(s => s.all())); },
  };
  const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'snapshot-test', IMAGES: {
    put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
    get: async (key: string) => {
      const data = store.get(key);
      if (!data) return null;
      const bytes = corrupt ? new TextEncoder().encode(JSON.stringify({ app: 'atlas-commerce', tables: {} })) : substitute || data;
      return { arrayBuffer: async () => bytes.slice().buffer };
    },
    list: async () => ({ objects: [], truncated: false }),
  } };
  const first = await createPreRestoreBackup(env, 'owner');
  const second = await createPreRestoreBackup(env, 'owner');
  expect(first).not.toBe(second);
  for (const [key, bytes] of original) expect(store.get(key)).toBe(bytes);
  expect([...store.keys()].sort()).toEqual([...original.keys(), first, second].sort());
  expect((await decryptBackupBytes(env, store.get(first)!)).tables.clients).toEqual([{ id: 1, name: 'current' }]);
  name = 'newer'; substitute = store.get(first)!;
  await expect(createPreRestoreBackup(env, 'owner')).rejects.toThrow('PRE_RESTORE_BACKUP_FAILED');
  substitute = null; corrupt = true;
  await expect(createPreRestoreBackup(env, 'owner')).rejects.toThrow('PRE_RESTORE_BACKUP_FAILED');
  for (const [key, bytes] of original) expect(store.get(key)).toBe(bytes);
});

it('uses bounded consistent capture for manual backups and refuses oversized data without publishing', async () => {
  const { Hono } = await import('hono');
  const { registerBackupRoutes } = await import('../routes/backups');
  const app = new Hono<{ Bindings: any }>();
  registerBackupRoutes(app, { requireOwner: () => ({ ok: true, username: 'owner' }), hmacSha256Hex: async () => '', writeAudit: async () => {}, purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }) });
  const store = new Map<string, Uint8Array>(); let oversized = false, batchCalls = 0;
  const db = { prepare(sql: string) { return { sql, bind() { return this; }, async all() {
    return { results: sql.includes('sqlite_master') ? [{ name: 'clients' }] : oversized ? Array.from({ length: 5001 }, (_, id) => ({ id })) : [{ id: 1 }] };
  } }; }, async batch(stmts: { all(): Promise<any> }[]) { batchCalls++; return Promise.all(stmts.map(s => s.all())); } };
  const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'manual-test', IMAGES: {
    put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
    list: async () => ({ objects: [], truncated: false }),
  } };
  const call = () => app.request('/api/admin/backup-now', { method: 'POST' }, env);
  expect((await call()).status).toBe(200);
  const latest = store.get('backups/latest.abk')!;
  expect((await decryptBackupBytes(env, latest)).tables.clients).toEqual([{ id: 1 }]);
  oversized = true;
  expect((await call()).status).toBe(500);
  expect(batchCalls).toBe(2);
  expect(store.get('backups/latest.abk')).toBe(latest);
});

it.each([true, false])('does not mix concurrent D1 writes in local D1 (full=%s)', async forceFull => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY, version INTEGER);\nCREATE TABLE invoices(id INTEGER PRIMARY KEY, version INTEGER);\nINSERT INTO clients VALUES(1, 0);\nINSERT INTO invoices VALUES(1, 0);');
    const store = new Map<string, Uint8Array>();
    const env = { BACKUP_ENCRYPTION_KEY: 'race-test', DB: db, IMAGES: {
      put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
      list: async () => ({ objects: [], truncated: false }),
    } };
    for (let version = 1; version <= 12; version++) {
      const [backup] = await Promise.all([
        runDailyBackup(env, { forceFull, consistent: true }),
        db.batch([db.prepare('UPDATE clients SET version = ? WHERE id = 1').bind(version), db.prepare('UPDATE invoices SET version = ? WHERE id = 1').bind(version)]),
      ]);
      expect(backup.ok).toBe(true);
      const data = await decryptBackupBytes(env, store.get('backups/latest.abk')!);
      expect(data.tables.clients[0].version).toBe(data.tables.invoices[0].version);
    }
  } finally { await mf.dispose(); }
}, 30000);


it('uses distinct archive keys for overlapping backup captures', async () => {
  const keys = new Set<string>();
  const db = { prepare(sql: string) { return { sql, bind() { return this; }, async all() { return { results: sql.includes('sqlite_master') ? [{ name: 'clients' }] : [{ id: 1 }] }; } }; },
    async batch(stmts: { all(): Promise<any> }[]) { return Promise.all(stmts.map(s => s.all())); } };
  const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'overlap-test', IMAGES: {
    put: async (key: string) => { keys.add(key); }, list: async () => ({ objects: [], truncated: false }),
  } };
  const [a, b] = await Promise.all([runDailyBackup(env, { forceFull: true, consistent: true }), runDailyBackup(env, { forceFull: true, consistent: true })]);
  expect(a.ok && b.ok).toBe(true);
  expect(a.key).not.toBe(b.key);
  expect(keys.has(a.key!)).toBe(true);
  expect(keys.has(b.key!)).toBe(true);
});

it('uses one bounded transaction for scheduled captures and refuses oversized snapshots', async () => {
  const { executeCronBackup } = await import('../routes/backups');
  const store = new Map<string, Uint8Array>(); const statements: string[] = [];
  let size = 5001, batchCount = 0;
  const db = {
    prepare(sql: string) { return { sql, bind() { return this; }, async first() { return null; }, async run() { return { success: true, meta: { changes: 0 } }; }, async all() {
      if (sql.includes('sqlite_master')) return { results: [{ name: 'clients' }, { name: 'audit_log' }] };
      if (sql.includes('FROM clients')) return { results: Array.from({ length: size }, (_, id) => ({ id })) };
      return { results: [] };
    } }; },
    async batch(stmts: { sql: string; all(): Promise<any> }[]) { batchCount++; statements.push(...stmts.map(s => s.sql)); return Promise.all(stmts.map(s => s.all())); },
  };
  const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'scheduled-test', IMAGES: {
    put: async (key: string, bytes: Uint8Array | string) => { store.set(key, typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes)); },
    get: async (key: string) => { const bytes = store.get(key); return bytes ? { arrayBuffer: async () => bytes.slice().buffer } : null; },
    head: async (key: string) => store.has(key) ? {} : null,
    list: async () => ({ objects: [], truncated: false }),
    delete: async () => {},
  } };
  expect((await executeCronBackup(env)).success).toBe(true);
  expect(batchCount).toBe(1);
  expect(statements.some(s => s.includes('FROM clients LIMIT 50001'))).toBe(true);
  expect(statements.some(s => s.includes("FROM (SELECT * FROM audit_log ORDER BY `id` DESC LIMIT 5000) ORDER BY `id` ASC"))).toBe(true);
  const latest = store.get('backups/latest.abk')!;
  expect((await decryptBackupBytes(env, latest)).tables.clients).toHaveLength(5001);
  size = 50001;
  expect((await executeCronBackup(env)).success).toBe(false);
  expect(batchCount).toBe(2);
  expect(store.get('backups/latest.abk')).toBe(latest);
});

it('reports a sanitized table and SQLite code when a capped-log ordering column is missing', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE ip_reputation(ip TEXT PRIMARY KEY, score REAL);');
    const store = new Map<string, Uint8Array>();
    const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'log-order-failure-test', IMAGES: {
      put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
      list: async () => ({ objects: [], truncated: false }),
    } };
    const result = await runDailyBackup(env, { forceFull: false, consistent: true });
    expect(result).toMatchObject({
      ok: false,
      failure_code: 'BACKUP_DATABASE_SNAPSHOT_FAILED',
      failure_stage: 'database_snapshot',
      failure_reason: 'database_read_failed',
      failure_detail: { operation: 'table_read', table: 'ip_reputation', database_error_code: 'SQLITE_ERROR' },
    });
    expect(store.size).toBe(0);
  } finally { await mf.dispose(); }
}, 30000);

it('reads capped log tables using their declared keys instead of assuming an id column', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec(`
      CREATE TABLE ip_reputation(ip TEXT PRIMARY KEY, score INTEGER NOT NULL DEFAULT 50, failed_count INTEGER DEFAULT 0, success_count INTEGER DEFAULT 0, blocked_until TEXT, updated_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE idempotency_keys(key TEXT PRIMARY KEY, route TEXT NOT NULL DEFAULT '', response_json TEXT NOT NULL DEFAULT '', status_code INTEGER DEFAULT 200, created_at TEXT DEFAULT (datetime('now')));
      INSERT INTO ip_reputation VALUES ('10.0.0.3', 3, 3, 0, NULL, '2026-01-03'), ('10.0.0.1', 1, 1, 0, NULL, '2026-01-01'), ('10.0.0.2', 2, 2, 0, NULL, '2026-01-02');
      INSERT INTO idempotency_keys VALUES ('key-c', '/c', '{}', 200, '2026-01-03'), ('key-a', '/a', '{}', 200, '2026-01-01'), ('key-b', '/b', '{}', 200, '2026-01-02');
    `);
    const store = new Map<string, Uint8Array>();
    const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'log-order-test', IMAGES: {
      put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
      list: async () => ({ objects: [], truncated: false }),
    } };
    const result = await runDailyBackup(env, { forceFull: false, consistent: true });
    expect(result.ok).toBe(true);
    const payload = await decryptBackupBytes(env, store.get('backups/latest.abk')!);
    expect(payload.tables.ip_reputation.map((row: { ip: string }) => row.ip)).toEqual(['10.0.0.1', '10.0.0.2', '10.0.0.3']);
    expect(payload.tables.idempotency_keys.map((row: { key: string }) => row.key)).toEqual(['key-a', 'key-b', 'key-c']);
  } finally { await mf.dispose(); }
}, 30000);

it.each([null, '', 'null', '[null]', '[1]', '[""]', '["  "]'])('rejects malformed tombstone value %s without publishing a snapshot', async value => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE app_config(key TEXT PRIMARY KEY, value TEXT);\nCREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nINSERT INTO app_users VALUES (1, "alice");');
    await db.prepare('INSERT INTO app_config VALUES (?, ?)').bind('deleted_accounts_tombstones', value).run();
    const latest = new Uint8Array([1, 2, 3]);
    const store = new Map<string, Uint8Array>([['backups/latest.abk', latest]]);
    const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'snapshot-test', IMAGES: {
      put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
      list: async () => ({ objects: [], truncated: false }),
    } };
    for (const forceFull of [true, false]) {
      const result = await runDailyBackup(env, { forceFull, consistent: true });
      expect(result.ok).toBe(false);
      expect(result.error).toContain('Backup tombstones invalid');
      expect(store.size).toBe(1);
      expect(store.get('backups/latest.abk')).toBe(latest);
    }
  } finally { await mf.dispose(); }
}, 30000);

it('atomically preserves concurrent account tombstones beyond 500 and rolls back invalid deletion batches', async () => {
  const { prepareDeletedAccountTombstone } = await import('../routes/backups');
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    const { ensureBackupPublicationGate } = await import('../lib/backupPublicationGate');
    await db.exec('CREATE TABLE backup_publication_gate(slot INTEGER PRIMARY KEY, token TEXT, started_at TEXT);');
    await ensureBackupPublicationGate(db as unknown as D1Database);
    await db.exec('CREATE TABLE app_config(key TEXT PRIMARY KEY, value TEXT);\nCREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nINSERT INTO app_users VALUES (1, "alice"), (2, "bob");');
    const old = Array.from({ length: 500 }, (_, i) => `old${i}`);
    await db.prepare('INSERT INTO app_config VALUES (?, ?)').bind('deleted_accounts_tombstones', JSON.stringify(old)).run();
    await Promise.all(['Alice', 'bob'].map((name, i) => db.batch([
      prepareDeletedAccountTombstone(db, name),
      db.prepare('DELETE FROM app_users WHERE id = ?').bind(i + 1),
    ])));
    await prepareDeletedAccountTombstone(db, 'ALICE').run();
    let row: any = await db.prepare('SELECT value FROM app_config WHERE key = ?').bind('deleted_accounts_tombstones').first();
    const names = JSON.parse(row.value);
    expect(names).toHaveLength(502);
    expect(names).toEqual(expect.arrayContaining([...old, 'alice', 'bob']));
    expect((await db.prepare('SELECT * FROM app_users').all()).results).toEqual([]);

    for (const invalid of [null, 'bad', '{}', '[null]', '[""]', JSON.stringify(['\t'])]) {
      await db.prepare('UPDATE app_config SET value = ?').bind(invalid).run();
      await db.prepare('INSERT INTO app_users VALUES (1, ?)').bind('charlie').run();
      await expect(db.batch([prepareDeletedAccountTombstone(db, 'charlie'), db.prepare('DELETE FROM app_users WHERE id = 1')])).rejects.toThrow();
      expect(await db.prepare('SELECT username FROM app_users WHERE id = 1').first()).toEqual({ username: 'charlie' });
      row = await db.prepare('SELECT value FROM app_config').first();
      expect(row.value).toBe(invalid);
      await db.prepare('DELETE FROM app_users WHERE id = 1').run();
    }
    await db.prepare('UPDATE app_config SET value = ?').bind('[]').run();
    await db.prepare('INSERT INTO app_users VALUES (1, ?)').bind('existing').run();
    await expect(db.batch([prepareDeletedAccountTombstone(db, 'delta'), db.prepare('INSERT INTO app_users VALUES (1, ?)').bind('duplicate')])).rejects.toThrow();
    expect((await db.prepare('SELECT value FROM app_config').first() as any).value).toBe('[]');
  } finally { await mf.dispose(); }
}, 30000);

it('captures table DDL with safety rows and verifies it before accepting the recovery copy', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT);\nINSERT INTO clients VALUES(1, "original");');
    const store = new Map<string, Uint8Array>(); let batchCount = 0;
    const env = { BACKUP_ENCRYPTION_KEY: 'schema-safety-test', DB: {
      prepare: (sql: string) => db.prepare(sql),
      batch: async (statements: any[]) => {
        const result = await db.batch(statements);
        if (++batchCount === 2) {
          await db.batch([db.prepare('ALTER TABLE clients ADD COLUMN extra TEXT'), db.prepare("UPDATE clients SET name='later'")]);
        }
        return result;
      },
    }, IMAGES: {
      put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
      get: async (key: string) => store.has(key) ? { arrayBuffer: async () => store.get(key)!.slice().buffer } : null,
      list: async () => ({ objects: [], truncated: false }),
    } };
    const key = await createPreRestoreBackup(env, 'owner');
    const data = await decryptBackupBytes(env, store.get(key)!);
    expect(data.tables.clients).toEqual([{ id: 1, name: 'original' }]);
    expect(data.d1_schema.clients).toBe('CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT)');
    expect((await db.prepare("SELECT sql FROM sqlite_master WHERE name='clients'").first() as any).sql).toContain('extra');
    expect((await db.prepare('SELECT name FROM clients').first() as any).name).toBe('later');
  } finally { await mf.dispose(); }
}, 30000);

it('does not publish a safety copy if captured DDL is missing', async () => {
  const store = new Map<string, Uint8Array>();
  const db = {
    prepare(sql: string) { return { sql, async all() { return { results: sql.includes('sqlite_master') ? [{ name: 'clients' }] : [{ id: 1 }] }; } }; },
    async batch(statements: { all(): Promise<any> }[]) { return Promise.all(statements.map(s => s.all())); },
  };
  const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'schema-safety-test', IMAGES: {
    put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
    list: async () => ({ objects: [], truncated: false }),
  } };
  await expect(createPreRestoreBackup(env, 'owner')).rejects.toThrow('PRE_RESTORE_BACKUP_FAILED');
  expect(store.size).toBe(0);
});

it('stores typed evidence, including large integers, without duplicating sensitive account data', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec(`CREATE TABLE clients(id INTEGER PRIMARY KEY, integer_value, real_value, text_value, blob_value, null_value);\nCREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nCREATE TABLE app_config(key TEXT PRIMARY KEY, value TEXT);\nINSERT INTO clients VALUES (1, 9007199254740993, 1.0, 'a' || char(0) || 'b', x'00ff', NULL);\nINSERT INTO app_users VALUES(1, 'deleted');\nINSERT INTO app_config VALUES ('deleted_accounts_tombstones', '["deleted"]');`);
    const store = new Map<string, Uint8Array>();
    const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'typed-safety-test', IMAGES: {
      put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
      get: async (key: string) => store.has(key) ? { arrayBuffer: async () => store.get(key)!.slice().buffer } : null,
      list: async () => ({ objects: [], truncated: false }),
    } };
    const key = await createPreRestoreBackup(env, 'owner');
    const payload = await decryptBackupBytes(env, store.get(key)!);
    expect(payload.d1_typed.clients.columns).toEqual(['id', 'integer_value', 'real_value', 'text_value', 'blob_value', 'null_value']);
    expect(payload.d1_typed.clients.rows).toEqual([[['integer', '1'], ['integer', '9007199254740993'], ['real', '1.0'], ['text', '610062'], ['blob', '00FF'], ['null', null]]]);
    expect(payload.d1_typed.app_users).toBeUndefined();
    expect(payload.d1_typed.app_config).toBeUndefined();
    expect(payload.tables.app_users).toEqual([]);
  } finally { await mf.dispose(); }
}, 30000);

it('fails closed when table columns change after typed-schema discovery', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY);\nINSERT INTO clients VALUES(1);');
    const store = new Map<string, Uint8Array>(); let batches = 0;
    const env = { DB: { prepare: (sql: string) => db.prepare(sql), batch: async (stmts: any[]) => {
      const result = await db.batch(stmts);
      if (++batches === 1) await db.prepare('ALTER TABLE clients ADD COLUMN new_value TEXT').run();
      return result;
    } }, BACKUP_ENCRYPTION_KEY: 'typed-safety-test', IMAGES: {
      put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
      get: async (key: string) => store.has(key) ? { arrayBuffer: async () => store.get(key)!.slice().buffer } : null,
      list: async () => ({ objects: [], truncated: false }),
    } };
    await expect(createPreRestoreBackup(env, 'owner')).rejects.toThrow('PRE_RESTORE_BACKUP_FAILED');
    expect(store.size).toBe(0);
    expect(await db.prepare('SELECT id FROM clients').first()).toEqual({ id: 1 });
  } finally { await mf.dispose(); }
}, 30000);

it('refuses a safety copy when typed evidence exceeds the combined byte limit', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY, text_value TEXT);');
    await db.prepare('INSERT INTO clients VALUES(1, ?)').bind('x'.repeat(3 * 1024 * 1024)).run();
    const store = new Map<string, Uint8Array>();
    const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'typed-safety-test', IMAGES: {
      put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
      get: async (key: string) => store.has(key) ? { arrayBuffer: async () => store.get(key)!.slice().buffer } : null,
      list: async () => ({ objects: [], truncated: false }),
    } };
    await expect(createPreRestoreBackup(env, 'owner')).rejects.toThrow('PRE_RESTORE_BACKUP_FAILED');
    expect(store.size).toBe(0);
  } finally { await mf.dispose(); }
}, 30000);

it('does not overwrite newer R2 backups while scrubbing a deleted account', async () => {
  const { purgeDeletedAccountFromBackups } = await import('../routes/backups');
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], r2Buckets: ['IMAGES'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB'); const bucket = await mf.getR2Bucket('IMAGES');
    await db.exec('CREATE TABLE backup_publication_gate(slot INTEGER PRIMARY KEY, token TEXT, started_at TEXT);');
    await db.exec(`CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT);\nCREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nCREATE TABLE app_config(key TEXT PRIMARY KEY, value TEXT);\nINSERT INTO clients VALUES(1, 'old');\nINSERT INTO app_users VALUES(1, 'alice'),(2,'bob');`);
    const env = { DB: db, IMAGES: bucket, BACKUP_ENCRYPTION_KEY: 'r2-scrub-race-test' };
    expect((await runDailyBackup(env, { forceFull: true, consistent: true })).ok).toBe(true);
    const latestKey = 'backups/latest.abk', chunkKey = 'backups/v5/tables/app_users.abk';
    const read = async (key: string) => (await (await bucket.get(key))!.arrayBuffer());
    const oldLatest = await read(latestKey), oldChunk = await read(chunkKey);
    await db.exec("UPDATE clients SET name='newer';\nUPDATE app_users SET username='bobby' WHERE id=2;");
    expect((await runDailyBackup(env, { forceFull: true, consistent: true })).ok).toBe(true);
    const newLatest = await read(latestKey), newChunk = await read(chunkKey);
    await bucket.put(latestKey, oldLatest); await bucket.put(chunkKey, oldChunk);
    const races = new Map([[latestKey, newLatest], [chunkKey, newChunk]]);
    const racingBucket = {
      get: (key: string) => bucket.get(key), list: (opts: any) => bucket.list(opts), delete: (key: string) => bucket.delete(key),
      put: async (key: string, data: any, opts: any) => {
        if (opts?.onlyIf && races.has(key)) { await bucket.put(key, races.get(key)!); races.delete(key); }
        return bucket.put(key, data, opts);
      },
    };
    await db.prepare("DELETE FROM app_users WHERE username='alice'").run();
    const result = await purgeDeletedAccountFromBackups({ ...env, IMAGES: racingBucket }, 'alice');
    expect(result.scrubFailed).toBe(0); expect(races.size).toBe(0);
    const latest = await decryptBackupBytes(env, await read(latestKey));
    const chunk = await decryptBackupBytes(env, await read(chunkKey));
    expect(latest.tables.clients).toEqual([{ id: 1, name: 'newer' }]);
    expect(latest.tables.app_users).toEqual([{ id: 2, username: 'bobby' }]);
    expect(chunk.rows).toEqual([{ id: 2, username: 'bobby' }]);
    // Repeated conflicts are reported and never fall back to an unconditional write.
    await bucket.put(latestKey, oldLatest);
    const alwaysConflicts = { ...racingBucket, put: async (key: string, data: any, opts: any) => key === latestKey && opts?.onlyIf ? null : bucket.put(key, data, opts) };
    const failed = await purgeDeletedAccountFromBackups({ ...env, IMAGES: alwaysConflicts }, 'alice');
    expect(failed.scrubFailed).toBe(1);
    expect(new Uint8Array(await read(latestKey))).toEqual(new Uint8Array(oldLatest));
  } finally { await mf.dispose(); }
}, 30000);

it.each(['full', 'recovery'] as const)('refuses %s publication if deletion commits after the captured D1 batch', async mode => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], r2Buckets: ['IMAGES'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB'); const bucket = await mf.getR2Bucket('IMAGES');
    await db.exec("CREATE TABLE app_config(key TEXT PRIMARY KEY, value TEXT);\nCREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nINSERT INTO app_users VALUES(1, 'alice');");
    // Only account/security tables exist, so no typed-schema planning batch
    // precedes the captured D1 batch in either mode.
    let batches = 0;
    const env = { DB: { prepare: (sql: string) => db.prepare(sql), batch: async (stmts: any[]) => {
      const result = await db.batch(stmts);
      if (++batches === 1) await db.batch([db.prepare("DELETE FROM app_users WHERE username='alice'"), db.prepare("INSERT INTO app_config VALUES('deleted_accounts_tombstones','[\"alice\"]')")]);
      return result;
    } }, IMAGES: bucket, BACKUP_ENCRYPTION_KEY: 'tombstone-race-test' };
    const result = mode === 'recovery'
      ? await runDailyBackup(env, { forceFull: true, consistent: true, recoveryKey: 'backups/pre-revert/atlas-prerevert-1111.abk' })
      : await runDailyBackup(env, { forceFull: true, consistent: true });
    expect(result).toMatchObject({ ok: false, error: 'Backup tombstones changed' });
    expect(await bucket.get('backups/latest.abk')).toBeNull();
    expect(await bucket.get('backups/v5/tables/app_users.abk')).toBeNull();
    expect((await bucket.list({ prefix: 'backups/pre-revert/' })).objects).toHaveLength(0);
    expect((await bucket.list({ prefix: 'backups/snapshots/' })).objects).toHaveLength(0);
  } finally { await mf.dispose(); }
}, 30000);

it('does not publish latest and removes its own archive if tombstones change after archive creation', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], r2Buckets: ['IMAGES'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB'); const bucket = await mf.getR2Bucket('IMAGES');
    await db.exec("CREATE TABLE app_config(key TEXT PRIMARY KEY, value TEXT);\nCREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nINSERT INTO app_users VALUES(1, 'alice');");
    await bucket.put('backups/latest.abk', new Uint8Array([1, 2, 3]));
    const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'tombstone-race-test', IMAGES: {
      list: (opts: any) => bucket.list(opts), delete: (key: string) => bucket.delete(key),
      put: async (key: string, data: any, opts: any) => {
        const result = await bucket.put(key, data, opts);
        if (key.startsWith('backups/snapshots/')) await db.batch([db.prepare("DELETE FROM app_users WHERE username='alice'"), db.prepare("INSERT INTO app_config VALUES('deleted_accounts_tombstones','[\"alice\"]')")]);
        return result;
      },
    } };
    expect(await runDailyBackup(env, { forceFull: true, consistent: true })).toMatchObject({ ok: false, error: 'Backup tombstones changed' });
    expect(new Uint8Array(await (await bucket.get('backups/latest.abk'))!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect((await bucket.list({ prefix: 'backups/snapshots/' })).objects).toHaveLength(0);
  } finally { await mf.dispose(); }
}, 30000);
