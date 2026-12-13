/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { expect, it } from 'vitest';
import { decryptBackupBytes } from '../routes/backups';

it('runs the bounded supervisor harness through the real DO alarm, D1 backup and R2 publication', async () => {
  const bundle = await build({ entryPoints: ['worker/__tests__/fixtures/scheduled-backup-worker.ts'], bundle: true, platform: 'browser', format: 'esm', conditions: ['workerd', 'worker', 'browser'], external: ['node:*'], write: false, logLevel: 'silent' });
  const key = 'synthetic-scheduled-backup-only';
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: '2026-10-20',
    compatibilityFlags: ['nodejs_compat', 'service_binding_extra_handlers'],
    d1Databases: ['DB'],
    r2Buckets: ['IMAGES'],
    durableObjects: { RESTORE_HUB: 'RestoreHub' },
    bindings: { BACKUP_ENCRYPTION_KEY: key },
  }));
  try {
    const db = await mf.getD1Database('DB');
    for (const name of ['0025_backup_run_history.sql', '0026_backup_run_diagnostic_fields.sql']) {
      const historyMigration = readFileSync(`migrations/${name}`, 'utf8')
        .split('\n').filter(line => !line.trimStart().startsWith('--')).join('\n');
      for (const statement of historyMigration.split(';').map(sql => sql.trim()).filter(Boolean)) await db.prepare(statement).run();
    }
    await db.exec("CREATE TABLE products(id INTEGER PRIMARY KEY, name TEXT NOT NULL); INSERT INTO products VALUES (1, 'scheduled smoke');");

    const handler = await mf.getWorker();
    const response = await handler.fetch('https://test.local/__test/scheduled-backup', { method: 'POST' } as any);
    expect(response.status).toBe(200);
    const invocation = await response.json() as any;
    expect(invocation).toMatchObject({ success: true, data: { status: 'ok', attempts: 1 } });

    const namespace = await mf.getDurableObjectNamespace('RESTORE_HUB');
    const stub = namespace.get(namespace.idFromName('cron-backup'));
    const status = await (await stub.fetch('https://cron-backup/cron-backup/status')).json() as any;
    expect(status.data).toMatchObject({ status: 'ok', attempts: 1, result: { success: true, snapshot_written: true } });
    expect(JSON.stringify(status.data)).not.toMatch(/backup_id|private-object-key|data:/);

    const r2 = await mf.getR2Bucket('IMAGES');
    const latest = await r2.get('backups/latest.abk');
    expect(latest).not.toBeNull();
    const payload = await decryptBackupBytes({ BACKUP_ENCRYPTION_KEY: key }, await latest!.arrayBuffer());
    expect(payload.tables.products).toEqual([{ id: 1, name: 'scheduled smoke' }]);
    const history = await db.prepare('SELECT source, outcome FROM backup_run_history ORDER BY id DESC LIMIT 1').first();
    expect(history).toEqual({ source: 'scheduled', outcome: 'created' });
  } finally {
    await mf.dispose();
  }
}, 60_000);
