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
