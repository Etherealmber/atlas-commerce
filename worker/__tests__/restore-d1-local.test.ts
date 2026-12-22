import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { restoreAtomicReplacement } from '../lib/restoreAtomicReplacement';

it('executes the replacement guard and rolls back a foreign-key failure in local D1', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY);\nCREATE TABLE invoices(id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients(id));\nINSERT INTO clients VALUES(1);\nINSERT INTO invoices VALUES(1,1);');
    const allow = new Set(['clients', 'invoices']);
    await restoreAtomicReplacement(db as unknown as D1Database, 'job-1', ['clients', 'invoices'], { clients: [{ id: 2 }], invoices: [{ id: 2, client_id: 2 }] }, allow);
    await expect(restoreAtomicReplacement(db as unknown as D1Database, 'job-2', ['clients', 'invoices'], { clients: [{ id: 3 }], invoices: [{ id: 3, client_id: 99 }] }, allow)).rejects.toThrow('RESTORE_BATCH_FAILED');
    expect((await db.prepare('SELECT * FROM clients').all()).results).toEqual([{ id: 2 }]);
    expect((await db.prepare('SELECT * FROM invoices').all()).results).toEqual([{ id: 2, client_id: 2 }]);
  } finally { await mf.dispose(); }
}, 30000);

it('allows exact Atlas product-search triggers but rejects modified triggers', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    const { ensureBillReceiptOperations } = await import('../lib/billReceiptAtomic');
    const { PRODUCTS_FTS_TABLE_SQL, PRODUCTS_FTS_INSERT_SQL, PRODUCTS_FTS_DELETE_SQL, PRODUCTS_FTS_UPDATE_SQL } = await import('../lib/productSearchSchema');
    await db.prepare('CREATE TABLE products(id INTEGER PRIMARY KEY, name TEXT, sku TEXT, barcode TEXT, category TEXT, variant_label TEXT)').run();
    for (const sql of [PRODUCTS_FTS_TABLE_SQL, PRODUCTS_FTS_INSERT_SQL, PRODUCTS_FTS_DELETE_SQL, PRODUCTS_FTS_UPDATE_SQL]) await db.prepare(sql).run();
    await ensureBillReceiptOperations(db as unknown as D1Database);
    await db.prepare("INSERT INTO products(id,name) VALUES (1,'oldname')").run();
    await restoreAtomicReplacement(db as unknown as D1Database, 'fts-job', ['products'], { products: [{ id: 2, name: 'newname' }] }, new Set(['products']));
    expect((await db.prepare("SELECT rowid FROM products_fts WHERE products_fts MATCH 'newname'").all()).results).toEqual([{ rowid: 2 }]);
    expect((await db.prepare("SELECT rowid FROM products_fts WHERE products_fts MATCH 'oldname'").all()).results).toEqual([]);
    await db.prepare('DROP TRIGGER products_fts_ad').run();
    await expect(restoreAtomicReplacement(db as unknown as D1Database, 'fts-missing', ['products'], { products: [{ id: 3, name: 'other' }] }, new Set(['products']))).rejects.toThrow('RESTORE_BATCH_FAILED');
    expect((await db.prepare("SELECT rowid FROM products_fts WHERE products_fts MATCH 'newname'").all()).results).toEqual([{ rowid: 2 }]);
    await db.prepare('CREATE TRIGGER products_fts_ad AFTER DELETE ON products BEGIN DELETE FROM products WHERE id = 2; END').run();
    await expect(restoreAtomicReplacement(db as unknown as D1Database, 'fts-bad', ['products'], { products: [{ id: 3, name: 'other' }] }, new Set(['products']))).rejects.toThrow('RESTORE_BATCH_FAILED');
    expect((await db.prepare('SELECT id FROM products').all()).results).toEqual([{ id: 2 }]);
  } finally { await mf.dispose(); }
}, 30000);

it('only permits the delivery cleanup trigger with its complete, consistent group', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    const { DELIVERY_NOTE_CLEANUP_TRIGGER_SQL, DELIVERY_NOTE_CLEANUP_MIGRATION_SQL } = await import('../lib/deliveryNoteTrigger');
    await db.exec('CREATE TABLE invoices(id INTEGER PRIMARY KEY);\nCREATE TABLE delivery_notes(id INTEGER PRIMARY KEY, invoice_id INTEGER);\nCREATE TABLE delivery_note_items(id INTEGER PRIMARY KEY, delivery_note_id INTEGER);\nINSERT INTO invoices VALUES(1);\nINSERT INTO delivery_notes VALUES(1,1);\nINSERT INTO delivery_note_items VALUES(1,1);');
    const allow = new Set(['invoices', 'delivery_notes', 'delivery_note_items']);
    const order = [...allow];
    const payload = { invoices: [{ id: 2 }], delivery_notes: [{ id: 2, invoice_id: 2 }, { id: 3, invoice_id: null }], delivery_note_items: [{ id: 2, delivery_note_id: 2 }] };
    const migration = readFileSync('migrations/0024_delivery_note_cleanup.sql', 'utf8');
    const migratedTrigger = migration.slice(migration.indexOf('CREATE TRIGGER'));
    for (const [i, sql] of [DELIVERY_NOTE_CLEANUP_TRIGGER_SQL, DELIVERY_NOTE_CLEANUP_MIGRATION_SQL, migratedTrigger].entries()) {
      await db.prepare(sql).run();
      await expect(restoreAtomicReplacement(db as unknown as D1Database, `partial-${i}`, ['invoices'], { invoices: [] }, allow)).rejects.toThrow('RESTORE_BATCH_FAILED');
      await restoreAtomicReplacement(db as unknown as D1Database, `complete-${i}`, order, payload, allow);
      expect((await db.prepare('SELECT id, invoice_id FROM delivery_notes ORDER BY id').all()).results).toEqual(payload.delivery_notes);
      await expect(restoreAtomicReplacement(db as unknown as D1Database, `orphan-${i}`, order, { ...payload, delivery_note_items: [{ id: 7, delivery_note_id: 99 }] }, allow)).rejects.toThrow('RESTORE_BATCH_FAILED');
      expect((await db.prepare('SELECT * FROM delivery_note_items').all()).results).toEqual(payload.delivery_note_items);
      await db.prepare('DROP TRIGGER delivery_notes_invoice_delete').run();
    }
    await db.prepare('CREATE TRIGGER delivery_notes_invoice_delete AFTER DELETE ON invoices BEGIN DELETE FROM delivery_notes; END').run();
    await expect(restoreAtomicReplacement(db as unknown as D1Database, 'spoof', order, payload, allow)).rejects.toThrow('RESTORE_BATCH_FAILED');
    expect((await db.prepare('SELECT * FROM invoices').all()).results).toEqual(payload.invoices);
  } finally { await mf.dispose(); }
}, 30000);

it('blocks security tables even without triggers and does not partially restore other tables', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec("CREATE TABLE clients(id INTEGER PRIMARY KEY);\nCREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nCREATE TABLE app_config(key TEXT PRIMARY KEY, value TEXT);\nCREATE TABLE api_keys(id INTEGER PRIMARY KEY, key_hash TEXT);\nINSERT INTO clients VALUES(1);\nINSERT INTO app_users VALUES(1, 'current');\nINSERT INTO app_config VALUES('twofa_enabled', '1');\nINSERT INTO api_keys VALUES(1, 'current');");
    const protectedTables = ['app_users', 'app_config', 'trusted_devices', 'webauthn_credentials', 'api_keys', 'webhooks', 'push_tokens', 'idempotency_keys', 'login_attempts', 'ip_reputation'];
    for (const table of protectedTables) {
      // Empty arrays also request destructive replacement and must be refused.
      await expect(restoreAtomicReplacement(db as unknown as D1Database, `security-${table}`, ['clients', table], { clients: [{ id: 2 }], [table]: [] }, new Set(['clients', table]))).rejects.toThrow('RESTORE_SECURITY_TABLE_BLOCKED');
    }
    expect((await db.prepare('SELECT * FROM clients').all()).results).toEqual([{ id: 1 }]);
    expect((await db.prepare('SELECT * FROM app_users').all()).results).toEqual([{ id: 1, username: 'current' }]);
    expect((await db.prepare('SELECT * FROM app_config').all()).results).toEqual([{ key: 'twofa_enabled', value: '1' }]);
    expect((await db.prepare('SELECT * FROM api_keys').all()).results).toEqual([{ id: 1, key_hash: 'current' }]);
    expect((await db.prepare("SELECT name FROM sqlite_master WHERE name='restore_atomic_commits'").all()).results).toEqual([]);
  } finally { await mf.dispose(); }
}, 30000);

it('handles a deferred FK cycle and rolls back an invalid cyclic replacement', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE a(id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES b(id));\nCREATE TABLE b(id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id));');
    const order = ['a', 'b']; const allowed = new Set(order);
    await restoreAtomicReplacement(db as unknown as D1Database, 'cycle-ok', order, { a: [{ id: 1, b_id: 1 }], b: [{ id: 1, a_id: 1 }] }, allowed);
    await expect(restoreAtomicReplacement(db as unknown as D1Database, 'cycle-bad', order, { a: [{ id: 2, b_id: 3 }], b: [{ id: 2, a_id: 2 }] }, allowed)).rejects.toThrow(/^RESTORE_(BATCH_FAILED|FOREIGN_KEY_CONSTRAINT)$/);
    expect((await db.prepare('SELECT * FROM a').all()).results).toEqual([{ id: 1, b_id: 1 }]);
    expect((await db.prepare('SELECT * FROM b').all()).results).toEqual([{ id: 1, a_id: 1 }]);
    expect(await db.prepare('SELECT job_id FROM restore_atomic_commits WHERE job_id=?').bind('cycle-bad').first()).toBeNull();
  } finally { await mf.dispose(); }
}, 30000);

it('deduplicates concurrent bounded replays of the same job and rejects a different payload', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY);\nINSERT INTO clients VALUES(1);');
    const typed = db as unknown as D1Database;
    const restore = () => restoreAtomicReplacement(typed, 'same-job', ['clients'], { clients: [{ id: 2 }] }, new Set(['clients']));
    const outcomes = await Promise.all([restore(), restore()]);
    expect(outcomes.filter(x => !x.alreadyApplied)).toHaveLength(1);
    expect(outcomes.filter(x => x.alreadyApplied)).toHaveLength(1);
    await expect(restoreAtomicReplacement(typed, 'same-job', ['clients'], { clients: [{ id: 3 }] }, new Set(['clients']))).rejects.toThrow('RESTORE_JOB_CONFLICT');
    expect((await db.prepare('SELECT * FROM clients').all()).results).toEqual([{ id: 2 }]);
  } finally { await mf.dispose(); }
}, 30000);

it('blocks an external cascade and leaves both selected and unselected data intact', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE parent(id INTEGER PRIMARY KEY);\nCREATE TABLE child(id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id) ON DELETE CASCADE);\nINSERT INTO parent VALUES(1);\nINSERT INTO child VALUES(1,1);');
    await expect(restoreAtomicReplacement(db as unknown as D1Database, 'external-cascade', ['parent'], { parent: [{ id: 2 }] }, new Set(['parent']))).rejects.toThrow('RESTORE_BATCH_FAILED');
    expect((await db.prepare('SELECT * FROM parent').all()).results).toEqual([{ id: 1 }]);
    expect((await db.prepare('SELECT * FROM child').all()).results).toEqual([{ id: 1, parent_id: 1 }]);
    expect(await db.prepare('SELECT job_id FROM restore_atomic_commits WHERE job_id=?').bind('external-cascade').first()).toBeNull();
  } finally { await mf.dispose(); }
}, 30000);

it('restores valid self-references and rolls back invalid self-references', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE tree(id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES tree(id));');
    const typed = db as unknown as D1Database; const allowed = new Set(['tree']);
    await restoreAtomicReplacement(typed, 'self-good', ['tree'], { tree: [{ id: 1, parent_id: 2 }, { id: 2, parent_id: 1 }] }, allowed);
    await expect(restoreAtomicReplacement(typed, 'self-bad', ['tree'], { tree: [{ id: 3, parent_id: 9 }] }, allowed)).rejects.toThrow(/^RESTORE_(BATCH_FAILED|FOREIGN_KEY_CONSTRAINT)$/);
    expect((await db.prepare('SELECT * FROM tree ORDER BY id').all()).results).toEqual([{ id: 1, parent_id: 2 }, { id: 2, parent_id: 1 }]);
    expect(await db.prepare('SELECT job_id FROM restore_atomic_commits WHERE job_id=?').bind('self-bad').first()).toBeNull();
  } finally { await mf.dispose(); }
}, 30000);
