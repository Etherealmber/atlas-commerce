import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { expect, it, vi } from 'vitest';
import { decryptBackupBytes, encryptRestoreWork, readPreRestoreBackupEvidence } from '../routes/backups';

it('runs the Rivet restore consumer with disposable workerd D1 and R2', async () => {
  const bundle = await build({ entryPoints: ['worker/__tests__/fixtures/restore-local-worker.ts'], bundle: true, platform: 'browser', format: 'esm', conditions: ['workerd', 'worker', 'browser'], external: ['node:*'], write: false, logLevel: 'silent' });
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-01-01', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'], r2Buckets: ['IMAGES'], bindings: { BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only', RIVET_ENDPOINT: 'https://haytamhgghts02-api.onrivet.dev', RIVET_TOKEN: 'local-test-token' },
  }));
  try {
    const db = await mf.getD1Database('DB');
    const r2 = await mf.getR2Bucket('IMAGES');
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT NOT NULL);\nCREATE TABLE invoices(id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients(id));\nINSERT INTO clients VALUES (1, "current");\nINSERT INTO invoices VALUES (1, 1);');
    const start = async (id: string, tables: unknown, order: string[], suppliedSafety?: { key: string; sha256: string }) => {
      const safety = suppliedSafety || await (await mf.dispatchFetch('https://local.test/test/safety')).json() as { key: string; sha256: string };
      const work = `backups/restore-work/${id}.json`;
      await r2.put(work, JSON.stringify({ tables }));
      const res = await mf.dispatchFetch('https://local.test/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, status: 'running', start: true, work_key: work, table_order: order, table_index: 0, safety_key: safety.key, safety_sha256: safety.sha256 }) });
      expect(res.status).toBe(200);
      return (await res.json() as any).data;
    };
    expect(await start('success', { clients: [{ id: 2, name: 'backup' }], invoices: [{ id: 2, client_id: 2 }] }, ['clients', 'invoices'])).toMatchObject({ status: 'ok' });
    expect((await db.prepare('SELECT * FROM clients').all()).results).toEqual([{ id: 2, name: 'backup' }]);
    expect((await db.prepare('SELECT * FROM invoices').all()).results).toEqual([{ id: 2, client_id: 2 }]);
    // A substituted, corrupt or plaintext work object must never reach D1.
    const workEnv = { BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only' };
    for (const kind of ['swapped', 'tampered', 'plaintext']) {
      const id = `invalid-work-${kind}`;
      const key = `backups/restore-work/${id}.abk`;
      const validForJob = await encryptRestoreWork(workEnv, id, { clients: [{ id: 9, name: 'wrong' }] }, null);
      const wrongJob = kind === 'swapped' ? await encryptRestoreWork(workEnv, 'other-job', { clients: [{ id: 9, name: 'wrong' }] }, null) : validForJob;
      const bytes = kind === 'plaintext' ? new TextEncoder().encode(JSON.stringify({ tables: { clients: [] } })) : (kind === 'swapped' ? wrongJob : validForJob).slice();
      if (kind === 'tampered') bytes[bytes.length - 1] ^= 1;
      await r2.put(key, bytes);
      const response = await mf.dispatchFetch('https://local.test/start', { method: 'POST', body: JSON.stringify({ id, status: 'running', start: true, work_key: key, table_order: ['clients'], table_index: 0 }) });
      expect((await response.json() as any).data).toMatchObject({ status: 'failed', error: 'RESTORE_PAYLOAD_INVALID' });
      expect((await db.prepare('SELECT * FROM clients').all()).results).toEqual([{ id: 2, name: 'backup' }]);
    }
    const staleSafety = await (await mf.dispatchFetch('https://local.test/test/safety')).json() as { key: string; sha256: string };
    await db.prepare('UPDATE clients SET name=? WHERE id=2').bind('concurrent edit').run();
    expect(await start('stale', { clients: [{ id: 2, name: 'old' }] }, ['clients'], staleSafety)).toMatchObject({ status: 'failed', error: 'RESTORE_BATCH_FAILED' });
    expect(await db.prepare('SELECT name FROM clients WHERE id=2').first()).toEqual({ name: 'concurrent edit' });
    await db.prepare('UPDATE clients SET name=? WHERE id=2').bind('backup').run();
    const missingSafety = await (await mf.dispatchFetch('https://local.test/test/safety')).json() as { key: string; sha256: string };
    await r2.delete(missingSafety.key);
    expect(await start('missing-safety', { clients: [{ id: 2, name: 'old' }] }, ['clients'], missingSafety)).toMatchObject({ status: 'failed', error: 'RESTORE_SAFETY_SNAPSHOT_INVALID' });
    expect(await db.prepare('SELECT name FROM clients WHERE id=2').first()).toEqual({ name: 'backup' });
    const changedSafety = await (await mf.dispatchFetch('https://local.test/test/safety')).json() as { key: string; sha256: string };
    const otherSafety = await (await mf.dispatchFetch('https://local.test/test/safety')).json() as { key: string; sha256: string };
    await r2.put(changedSafety.key, await (await r2.get(otherSafety.key))!.arrayBuffer());
    expect(await start('replaced-safety', { clients: [{ id: 2, name: 'old' }] }, ['clients'], changedSafety)).toMatchObject({ status: 'failed', error: 'RESTORE_SAFETY_SNAPSHOT_INVALID' });
    expect(await db.prepare('SELECT name FROM clients WHERE id=2').first()).toEqual({ name: 'backup' });
    await db.exec('CREATE TABLE audit_log(username TEXT, value TEXT);\nINSERT INTO audit_log VALUES("alice", "current");');
    expect(await start('scrubbed-table', { audit_log: [{ username: 'alice', value: 'old' }] }, ['audit_log'])).toMatchObject({ status: 'failed', error: 'RESTORE_SAFETY_SNAPSHOT_INVALID' });
    expect(await db.prepare('SELECT value FROM audit_log').first()).toEqual({ value: 'current' });
    expect(await start('rollback', { clients: [{ id: 3, name: 'bad' }], invoices: [{ id: 3, client_id: 999 }] }, ['clients', 'invoices'])).toMatchObject({ status: 'failed', error: 'RESTORE_BATCH_FAILED' });
    expect((await db.prepare('SELECT * FROM clients').all()).results).toEqual([{ id: 2, name: 'backup' }]);
    expect((await db.prepare('SELECT * FROM invoices').all()).results).toEqual([{ id: 2, client_id: 2 }]);
    await db.exec('CREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nINSERT INTO app_users VALUES(1, "active");');
    expect(await start('security', { app_users: [] }, ['app_users'])).toMatchObject({ status: 'failed', error: 'RESTORE_SECURITY_TABLE_BLOCKED' });
    expect((await db.prepare('SELECT * FROM app_users').all()).results).toEqual([{ id: 1, username: 'active' }]);

    const lease = await mf.dispatchFetch('https://local.test/reserve', { method: 'PUT', body: JSON.stringify({ id: 'leased', status: 'running', reservation_required: true }) });
    expect(lease.status).toBe(200);
    const contender = await mf.dispatchFetch('https://local.test/reserve', { method: 'PUT', body: JSON.stringify({ id: 'contender', status: 'running', reservation_required: true }) });
    expect(contender.status).toBe(409);
    const leaseSafety = await (await mf.dispatchFetch('https://local.test/test/safety')).json() as { key: string; sha256: string };
    await r2.put('backups/restore-work/leased.json', JSON.stringify({ tables: { clients: [{ id: 2, name: 'backup' }] } }));
    const leasedStart = await mf.dispatchFetch('https://local.test/start', { method: 'POST', body: JSON.stringify({ id: 'leased', status: 'running', start: true, reservation_required: true, work_key: 'backups/restore-work/leased.json', table_order: ['clients'], table_index: 0, safety_key: leaseSafety.key, safety_sha256: leaseSafety.sha256 }) });
    expect((await leasedStart.json() as any).data).toMatchObject({ status: 'ok' });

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

it('backs up and restores synthetic data through the Worker API and Rivet coordination', async () => {
  const bundle = await build({ entryPoints: ['worker/__tests__/fixtures/restore-local-worker.ts'], bundle: true, platform: 'browser', format: 'esm', conditions: ['workerd', 'worker', 'browser'], external: ['node:*'], write: false, logLevel: 'silent' });
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-01-01', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'], r2Buckets: ['IMAGES'], bindings: { BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only', RIVET_ENDPOINT: 'https://haytamhgghts02-api.onrivet.dev', RIVET_TOKEN: 'local-test-token' },
  }));
  try {
    const db = await mf.getD1Database('DB');
    const r2 = await mf.getR2Bucket('IMAGES');
    for (const name of ['0025_backup_run_history.sql', '0026_backup_run_diagnostic_fields.sql']) {
      const migration = readFileSync(`migrations/${name}`, 'utf8')
        .split('\n').filter(line => !line.trimStart().startsWith('--')).join('\n');
      for (const statement of migration.split(';').map(sql => sql.trim()).filter(Boolean)) await db.prepare(statement).run();
    }
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT NOT NULL);\nCREATE TABLE invoices(id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients(id));\nINSERT INTO clients VALUES (1, "backup version");\nINSERT INTO invoices VALUES (1, 1);');
    const backup = await mf.dispatchFetch('https://local.test/api/admin/backup-now', { method: 'POST' });
    expect(backup.status).toBe(200);
    const backupBody = await backup.json() as any;
    expect(backupBody.data).toMatchObject({ bytes: expect.any(Number), r2_keys: expect.any(Number), changed_tables: expect.any(Number) });
    expect(JSON.stringify(backupBody)).not.toMatch(/backup_id|snapshot_sha256|backups\/snapshots\//);
    const manualHistory = await db.prepare('SELECT source, outcome FROM backup_run_history ORDER BY id DESC LIMIT 1').first();
    expect(manualHistory).toEqual({ source: 'synchronous', outcome: 'created' });
    const statusResponse = await mf.dispatchFetch('https://local.test/api/admin/backup-status');
    expect(statusResponse.headers.get('Cache-Control')).toContain('no-store');
    const statusBefore = await statusResponse.json() as any;
    expect(statusBefore.data.has_latest).toBe(true);
    expect(statusBefore.data.last_checked).toBeTruthy();
    expect(statusBefore.data.cron_status).toBe('available');
    const latest = new Uint8Array(await (await r2.get('backups/latest.abk'))!.arrayBuffer());
    const currentList = await r2.list({ prefix: 'backups/snapshots/' });
    const snapshotKey = currentList.objects.find(item => item.key.startsWith('backups/snapshots/'))?.key;
    expect(snapshotKey).toMatch(/^backups\/snapshots\/atlas-.+\.abk$/);
    const legacyKey = 'backups/30m/atlas-legacy-fixture.abk';
    await r2.put(legacyKey, latest);
    const listed = await mf.dispatchFetch('https://local.test/api/admin/backups');
    const listedBody = await listed.json() as any;
    expect(listed.status).toBe(200);
    expect(listed.headers.get('Cache-Control')).toContain('no-store');
    expect(listedBody).toMatchObject({ success: true, complete: true, truncated: false });
    expect(listedBody.data.map((item: any) => item.key)).toEqual(expect.arrayContaining([snapshotKey, legacyKey, 'backups/latest.abk']));

    const restoreArchiveAndWait = async (key: string) => {
      const response = await mf.dispatchFetch('https://local.test/api/admin/backups/restore', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }),
      });
      expect(response.status).toBe(200);
      const id = (await response.json() as any).data.job_id;
      let job: any;
      await vi.waitFor(async () => {
        const status = await mf.dispatchFetch(`https://local.test/api/admin/backups/restore-status?id=${id}`);
        job = (await status.json() as any).data;
        expect(job?.status).toBe('ok');
      }, { timeout: 15000, interval: 100 });
      return job;
    };
    await db.prepare('UPDATE clients SET name = ? WHERE id = 1').bind('current version').run();
    const job = await restoreArchiveAndWait(snapshotKey!);
    expect((await db.prepare('SELECT * FROM clients').all()).results).toEqual([{ id: 1, name: 'backup version' }]);
    expect((await db.prepare('SELECT * FROM invoices').all()).results).toEqual([{ id: 1, client_id: 1 }]);
    expect(job.safety_key).toMatch(/^backups\/pre-revert\//);
    const safety = await r2.get(job.safety_key);
    expect(safety).not.toBeNull();
    const recovered = await decryptBackupBytes({ BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only' }, await safety!.arrayBuffer());
    expect(recovered.tables.clients).toEqual([{ id: 1, name: 'current version' }]);
    expect(recovered.d1_schema.clients).toBe('CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
    expect(recovered.d1_typed.clients).toEqual({ columns: ['id', 'name'], rows: [[['integer', '1'], ['text', '63757272656E742076657273696F6E']]] });
    expect(recovered.d1_schema.invoices).toBe('CREATE TABLE invoices(id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients(id))');
    expect(job.safety_sha256).toMatch(/^[a-f0-9]{64}$/);
    const readerEnv = { IMAGES: r2, BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only' };
    const evidence = await readPreRestoreBackupEvidence(readerEnv, job.safety_key, job.safety_sha256);
    expect(evidence.typed.clients).toEqual(recovered.d1_typed.clients);
    await expect(readPreRestoreBackupEvidence(readerEnv, job.safety_key, '0'.repeat(64))).rejects.toThrow('RESTORE_SAFETY_SNAPSHOT_INVALID');
    await expect(readPreRestoreBackupEvidence(readerEnv, 'backups/latest.abk', job.safety_sha256)).rejects.toThrow('RESTORE_SAFETY_SNAPSHOT_INVALID');
    const safetyBytes = await (await r2.get(job.safety_key))!.arrayBuffer();
    await r2.put(job.safety_key, latest);
    await expect(readPreRestoreBackupEvidence(readerEnv, job.safety_key, job.safety_sha256)).rejects.toThrow('RESTORE_SAFETY_SNAPSHOT_INVALID');
    await r2.delete(job.safety_key);
    await expect(readPreRestoreBackupEvidence(readerEnv, job.safety_key, job.safety_sha256)).rejects.toThrow('RESTORE_SAFETY_SNAPSHOT_INVALID');
    await r2.put(job.safety_key, safetyBytes);

    expect(new Uint8Array(await (await r2.get('backups/latest.abk'))!.arrayBuffer())).toEqual(latest);
    await db.prepare('UPDATE clients SET name = ? WHERE id = 1').bind('legacy restore probe').run();
    await restoreArchiveAndWait(legacyKey);
    expect((await db.prepare('SELECT * FROM clients').all()).results).toEqual([{ id: 1, name: 'backup version' }]);
    expect((await db.prepare('SELECT * FROM invoices').all()).results).toEqual([{ id: 1, client_id: 1 }]);

    // An archive beyond the bounded single-request limit is staged outside
    // live tables and published in one transaction with its pre-image.
    const restoreAndWait = async (body: unknown) => {
      const started = await mf.dispatchFetch('https://local.test/api/admin/backups/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      expect(started.status).toBe(200);
      const jobId = (await started.json() as any).data.job_id;
      let current: any;
      await vi.waitFor(async () => {
        current = (await (await mf.dispatchFetch(`https://local.test/api/admin/backups/restore-status?id=${jobId}`)).json() as any).data;
        expect(['ok', 'failed']).toContain(current?.status);
      }, { timeout: 30000, interval: 100 });
      return { jobId, job: current };
    };
    const big = Array.from({ length: 5001 }, (_, index) => ({ id: index + 1, name: `archive ${index + 1}` }));
    const staged = await restoreAndWait({ payload: { app: 'atlas-commerce', version: 2, tables: { clients: big, invoices: [{ id: 1, client_id: 5001 }] } }, scope: 'business_preserving_security' });
    expect(staged.job).toMatchObject({ status: 'ok', restore_mode: 'staged', safety_exported: true, rows: 5002 });
    expect(await db.prepare('SELECT count(*) AS n, min(name) AS first FROM clients').first()).toEqual({ n: 5001, first: 'archive 1' });
    expect(await db.prepare('SELECT client_id FROM invoices').first()).toEqual({ client_id: 5001 });
    const exported = await decryptBackupBytes({ BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only' }, await (await r2.get(staged.job.safety_key))!.arrayBuffer());
    expect(exported).toMatchObject({ kind: 'staged_restore_preimage', restore_job_id: staged.jobId, lossy_tables: [] });
    expect(exported.tables.clients).toEqual([{ id: 1, name: 'backup version' }]);
    expect(exported.tables.invoices).toEqual([{ id: 1, client_id: 1 }]);
    expect(await r2.get(`backups/restore-work/${staged.jobId}.abk`)).toBeNull();
    for (const table of ['restore_stage_rows', 'restore_preimage_rows', 'restore_preimage_tables']) expect(await db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).toEqual({ n: 0 });

    // A failing staged publication rolls back the entire transaction.
    const dangling = await restoreAndWait({ payload: { app: 'atlas-commerce', version: 2, tables: { clients: big, invoices: [{ id: 2, client_id: 999999 }] } }, scope: 'business_preserving_security' });
    expect(dangling.job).toMatchObject({ status: 'failed', error: 'RESTORE_BATCH_FAILED' });
    expect(await db.prepare('SELECT client_id FROM invoices').first()).toEqual({ client_id: 5001 });
    for (const table of ['restore_stage_rows', 'restore_preimage_rows']) expect(await db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).toEqual({ n: 0 });

    // The exported pre-image restores the previous live data.
    const undo = await restoreAndWait({ payload: { app: 'atlas-commerce', version: 2, tables: exported.tables }, scope: 'business_preserving_security' });
    expect(undo.job).toMatchObject({ status: 'ok', restore_mode: 'staged' });
    expect((await db.prepare('SELECT * FROM clients').all()).results).toEqual([{ id: 1, name: 'backup version' }]);

    // Live data beyond the bounded safety copy limit also uses the staged
    // mode, rather than blocking every restore once a database grows.
    await db.prepare(`WITH RECURSIVE seq(x) AS (SELECT 2 UNION ALL SELECT x + 1 FROM seq WHERE x < 5002)
      INSERT INTO clients(id, name) SELECT x, 'synthetic' FROM seq`).run();
    const fromLatest = await restoreAndWait({ key: 'backups/latest.abk' });
    expect(fromLatest.job).toMatchObject({ status: 'ok', restore_mode: 'staged', safety_exported: true });
    expect(await db.prepare('SELECT count(*) AS n FROM clients').first()).toEqual({ n: 1 });
    const liveCopy = await decryptBackupBytes({ BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only' }, await (await r2.get(fromLatest.job.safety_key))!.arrayBuffer());
    expect(liveCopy.tables.clients).toHaveLength(5002);
    expect(new Uint8Array(await (await r2.get('backups/latest.abk'))!.arrayBuffer())).toEqual(latest);

    // Beyond the staged limit nothing is written.
    const tooBig = await restoreAndWait({ payload: { app: 'atlas-commerce', version: 2, tables: { clients: Array.from({ length: 50001 }, (_, index) => ({ id: index + 1 })) } }, scope: 'business_preserving_security' });
    expect(tooBig.job).toMatchObject({ status: 'failed', error: 'RESTORE_TOO_LARGE' });
    expect(await r2.get(`backups/restore-work/${tooBig.jobId}.abk`)).toBeNull();
    expect(await db.prepare('SELECT count(*) AS n FROM clients').first()).toEqual({ n: 1 });
  } finally { await mf.dispose(); }
}, 60000);

it('supports an explicit business-only restore while preserving live account, security and audit data', async () => {
  const bundle = await build({ entryPoints: ['worker/__tests__/fixtures/restore-local-worker.ts'], bundle: true, platform: 'browser', format: 'esm', conditions: ['workerd', 'worker', 'browser'], external: ['node:*'], write: false, logLevel: 'silent' });
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-01-01', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'], r2Buckets: ['IMAGES'], bindings: { BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only', RIVET_ENDPOINT: 'https://haytamhgghts02-api.onrivet.dev', RIVET_TOKEN: 'local-test-token' },
  }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec(`CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);
      CREATE TABLE app_config(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE api_keys(id INTEGER PRIMARY KEY, secret TEXT);
      CREATE TABLE audit_log(id INTEGER PRIMARY KEY, username TEXT, entity TEXT);
      INSERT INTO clients VALUES(1, 'backup');
      INSERT INTO app_users VALUES(1, 'former');
      INSERT INTO app_config VALUES('security', 'old');
      INSERT INTO api_keys VALUES(1, 'old-key');
      INSERT INTO audit_log VALUES(1, 'former', 'old-audit');`);
    expect((await mf.dispatchFetch('https://local.test/api/admin/backup-now', { method: 'POST' })).status).toBe(200);
    await db.exec(`UPDATE clients SET name='current';
      UPDATE app_users SET username='active';
      UPDATE app_config SET value='secure' WHERE key='security';
      UPDATE api_keys SET secret='rotated';
      UPDATE audit_log SET username='active', entity='current-audit';`);
    const request = (body: any) => mf.dispatchFetch('https://local.test/api/admin/backups/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect((await request({ key: 'backups/latest.abk', scope: 'bogus' })).status).toBe(400);
    const startAndWait = async (body: any) => {
      const res = await request(body); expect(res.status).toBe(200);
      const id = (await res.json() as any).data.job_id; let job: any;
      await vi.waitFor(async () => {
        job = (await (await mf.dispatchFetch(`https://local.test/api/admin/backups/restore-status?id=${id}`)).json() as any).data;
        expect(['ok', 'failed']).toContain(job?.status);
      }, { timeout: 15000, interval: 100 });
      return job;
    };
    expect(await startAndWait({ key: 'backups/latest.abk' })).toMatchObject({ status: 'failed', error: 'RESTORE_SECURITY_TABLE_BLOCKED' });
    expect(await db.prepare('SELECT name FROM clients').first()).toEqual({ name: 'current' });
    const result = await startAndWait({ key: 'backups/latest.abk', scope: 'business_preserving_security' });
    expect(result).toMatchObject({ status: 'ok', restore_scope: 'business_preserving_security' });
    expect(result.preserved_tables).toEqual(expect.arrayContaining(['app_users', 'app_config', 'api_keys', 'audit_log']));
    expect(result.message).toContain('restauration partielle');
    expect(await db.prepare('SELECT name FROM clients').first()).toEqual({ name: 'backup' });
    expect(await db.prepare('SELECT username FROM app_users').first()).toEqual({ username: 'active' });
    expect(await db.prepare('SELECT value FROM app_config WHERE key=?').bind('security').first()).toEqual({ value: 'secure' });
    expect(await db.prepare('SELECT secret FROM api_keys').first()).toEqual({ secret: 'rotated' });
    expect(await db.prepare('SELECT username, entity FROM audit_log').first()).toEqual({ username: 'active', entity: 'current-audit' });
    expect(result.unavailable_tables).toContain('categories');
    // An old snapshot can omit a business table introduced later. An empty
    // live table is harmless; rows added later must still block replacement.
    await db.exec('CREATE TABLE categories(id INTEGER PRIMARY KEY, name TEXT);\nUPDATE clients SET name="before empty restore";');
    const emptyNewTable = await startAndWait({ key: 'backups/latest.abk', scope: 'business_preserving_security' });
    expect(emptyNewTable).toMatchObject({ status: 'ok' });
    expect(await db.prepare('SELECT name FROM clients').first()).toEqual({ name: 'backup' });
    await db.exec('INSERT INTO categories VALUES(1, "newer business data");\nUPDATE clients SET name="after restore";');
    const missingBusiness = await startAndWait({ key: 'backups/latest.abk', scope: 'business_preserving_security' });
    expect(missingBusiness).toMatchObject({ status: 'failed', error: 'RESTORE_OMITTED_TABLE_NOT_EMPTY' });
    expect(await db.prepare('SELECT name FROM clients').first()).toEqual({ name: 'after restore' });
    expect(await db.prepare('SELECT name FROM categories').first()).toEqual({ name: 'newer business data' });
    const malformed = await startAndWait({ scope: 'business_preserving_security', payload: { app: 'atlas-commerce', tables: { clients: {}, app_users: [] } } });
    expect(malformed).toMatchObject({ status: 'failed', error: 'RESTORE_INVALID_TABLE' });
    expect(await db.prepare('SELECT name FROM clients').first()).toEqual({ name: 'after restore' });
  } finally { await mf.dispose(); }
}, 60000);

it('archives personnel, payroll and cash tables without replacing them in business restore', async () => {
  const bundle = await build({ entryPoints: ['worker/__tests__/fixtures/restore-local-worker.ts'], bundle: true, platform: 'browser', format: 'esm', conditions: ['workerd', 'worker', 'browser'], external: ['node:*'], write: false, logLevel: 'silent' });
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-01-01', compatibilityFlags: ['nodejs_compat'], d1Databases: ['DB'], r2Buckets: ['IMAGES'], bindings: { BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only', RIVET_ENDPOINT: 'https://haytamhgghts02-api.onrivet.dev', RIVET_TOKEN: 'local-test-token' } }));
  try {
    const db = await mf.getD1Database('DB');
    const names = ['employees', 'employee_payments', 'employee_attendance', 'payroll_settings', 'payroll_runs', 'payroll_lines', 'cash_shifts', 'cash_shift_movements'];
    await db.exec(["CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT);", "INSERT INTO clients VALUES(1,'old');", ...names.flatMap(name => [`CREATE TABLE ${name}(id INTEGER PRIMARY KEY, value TEXT);`, `INSERT INTO ${name} VALUES(1,'archived');`])].join('\n'));
    expect((await mf.dispatchFetch('https://local.test/api/admin/backup-now', { method: 'POST' })).status).toBe(200);
    const r2 = await mf.getR2Bucket('IMAGES');
    const backup = await decryptBackupBytes({ BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only' }, await (await r2.get('backups/latest.abk'))!.arrayBuffer());
    for (const name of names) expect(backup.tables[name]).toEqual([{ id: 1, value: 'archived' }]);
    await db.exec(["UPDATE clients SET name='live';", ...names.map(name => `UPDATE ${name} SET value='current';`)].join('\n'));
    const started = await mf.dispatchFetch('https://local.test/api/admin/backups/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'backups/latest.abk', scope: 'business_preserving_security' }) });
    expect(started.status).toBe(200);
    const id = (await started.json() as any).data.job_id;
    let job: any;
    await vi.waitFor(async () => { job = (await (await mf.dispatchFetch(`https://local.test/api/admin/backups/restore-status?id=${id}`)).json() as any).data; expect(['ok', 'failed']).toContain(job?.status); }, { timeout: 15000, interval: 100 });
    expect(job.status).toBe('ok');
    expect(await db.prepare('SELECT name FROM clients').first()).toEqual({ name: 'old' });
    for (const name of names) expect(await db.prepare(`SELECT value FROM ${name}`).first()).toEqual({ value: 'current' });
    // Archive-only data must not exhaust the bounded pre-restore safety copy,
    // because these tables are never replaced by this restore mode.
    await db.exec("WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i+1 FROM n WHERE i < 5100) INSERT INTO employee_attendance(id,value) SELECT i,'history' FROM n;");
    const safetyResponse = await mf.dispatchFetch('https://local.test/test/safety');
    expect(safetyResponse.status).toBe(200);
    const safety = await safetyResponse.json() as { key: string };
    const safetyPayload = await decryptBackupBytes({ BACKUP_ENCRYPTION_KEY: 'synthetic-local-test-only' }, await (await r2.get(safety.key))!.arrayBuffer());
    expect(safetyPayload.tables.employee_attendance).toBeUndefined();
    expect(safetyPayload.tables.clients).toEqual([{ id: 1, name: 'old' }]);
  } finally { await mf.dispose(); }
}, 60000);
