import { expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { decryptBackupBytes, runDailyBackup } from '../routes/backups';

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
  expect((await runDailyBackup(env, { forceFull: true, consistent: true })).ok).toBe(false);
  expect(store.size).toBe(1);
  expect(store.get('backups/latest.abk')).toBe(old);
});
