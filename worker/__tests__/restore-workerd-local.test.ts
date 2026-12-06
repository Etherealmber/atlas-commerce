import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { expect, it } from 'vitest';
import { decryptBackupBytes } from '../routes/backups';

it('runs RestoreHub with disposable workerd Durable Objects, D1 and R2', async () => {
  const bundle = await build({ entryPoints: ['worker/__tests__/fixtures/restore-local-worker.ts'], bundle: true, platform: 'browser', format: 'esm', conditions: ['workerd', 'worker', 'browser'], external: ['node:*'], write: false, logLevel: 'silent' });
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-01-01', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'], r2Buckets: ['IMAGES'], durableObjects: { RESTORE_HUB: 'RestoreHub' }, bindings: { BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only' },
  }));
  try {
    const db = await mf.getD1Database('DB');
    const r2 = await mf.getR2Bucket('IMAGES');
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT NOT NULL);\nCREATE TABLE invoices(id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients(id));\nINSERT INTO clients VALUES (1, "current");\nINSERT INTO invoices VALUES (1, 1);');
    const start = async (id: string, tables: unknown, order: string[]) => {
      const work = `test/${id}.json`;
      await r2.put(work, JSON.stringify({ tables }));
      const res = await mf.dispatchFetch('https://local.test/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, status: 'running', start: true, work_key: work, table_order: order, table_index: 0 }) });
      expect(res.status).toBe(200);
      return (await res.json() as any).data;
    };
    expect(await start('success', { clients: [{ id: 2, name: 'backup' }], invoices: [{ id: 2, client_id: 2 }] }, ['clients', 'invoices'])).toMatchObject({ status: 'ok' });
    expect((await db.prepare('SELECT * FROM clients').all()).results).toEqual([{ id: 2, name: 'backup' }]);
    expect((await db.prepare('SELECT * FROM invoices').all()).results).toEqual([{ id: 2, client_id: 2 }]);
    expect(await start('rollback', { clients: [{ id: 3, name: 'bad' }], invoices: [{ id: 3, client_id: 999 }] }, ['clients', 'invoices'])).toMatchObject({ status: 'failed', error: 'RESTORE_BATCH_FAILED' });
    expect((await db.prepare('SELECT * FROM clients').all()).results).toEqual([{ id: 2, name: 'backup' }]);
    expect((await db.prepare('SELECT * FROM invoices').all()).results).toEqual([{ id: 2, client_id: 2 }]);
    await db.exec('CREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nINSERT INTO app_users VALUES(1, "active");');
    expect(await start('security', { app_users: [] }, ['app_users'])).toMatchObject({ status: 'failed', error: 'RESTORE_SECURITY_TABLE_BLOCKED' });
    expect((await db.prepare('SELECT * FROM app_users').all()).results).toEqual([{ id: 1, username: 'active' }]);

    const backup = async () => (await (await mf.dispatchFetch('https://local.test/test/backup', { method: 'POST' })).json()) as any;
    expect((await backup()).ok).toBe(true);
    const before = new Uint8Array(await (await r2.get('backups/latest.abk'))!.arrayBuffer());
    const payload = await decryptBackupBytes({ BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only' }, before);
    expect(payload.tables.clients).toEqual([{ id: 2, name: 'backup' }]);
    expect(payload.tables.invoices).toEqual([{ id: 2, client_id: 2 }]);
    await db.prepare(`WITH RECURSIVE seq(x) AS (SELECT 3 UNION ALL SELECT x + 1 FROM seq WHERE x < 5003)
      INSERT INTO clients(id, name) SELECT x, 'synthetic' FROM seq`).run();
    expect(await backup()).toMatchObject({ ok: false, error: 'Backup snapshot exceeds row limit' });
    expect(new Uint8Array(await (await r2.get('backups/latest.abk'))!.arrayBuffer())).toEqual(before);
  } finally { await mf.dispose(); }
}, 60000);
