import { expect, it } from 'vitest';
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
