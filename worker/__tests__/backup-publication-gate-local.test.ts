import { expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { runDailyBackup, purgeDeletedAccountFromBackups, prepareDeletedAccountTombstone, decryptBackupBytes } from '../routes/backups';

it('serializes account deletion after an in-flight backup and scrubs the completed snapshot', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], r2Buckets: ['IMAGES'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB'); const bucket = await mf.getR2Bucket('IMAGES');
    await db.exec("CREATE TABLE app_config(key TEXT PRIMARY KEY, value TEXT);\nCREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nINSERT INTO app_users VALUES(1, 'alice');");
    let announce!: () => void, resume!: () => void;
    const writing = new Promise<void>(r => { announce = r; }); const paused = new Promise<void>(r => { resume = r; });
    let first = true;
    const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'publication-gate-test', IMAGES: {
      get: (key: string) => bucket.get(key), head: (key: string) => bucket.head(key), list: (opts: any) => bucket.list(opts), delete: (key: string) => bucket.delete(key),
      put: async (key: string, bytes: any, opts: any) => { if (first) { first = false; announce(); await paused; } return bucket.put(key, bytes, opts); },
    } };
    const backup = runDailyBackup(env, { forceFull: true, consistent: true });
    await writing;
    await expect(db.batch([prepareDeletedAccountTombstone(db as unknown as D1Database, 'alice'), db.prepare("DELETE FROM app_users WHERE username='alice'")])).rejects.toThrow();
    expect(await db.prepare('SELECT username FROM app_users').first()).toEqual({ username: 'alice' });
    expect(await db.prepare('SELECT value FROM app_config').first()).toBeNull();
    expect(await runDailyBackup(env, { forceFull: true, consistent: true })).toMatchObject({ ok: false, error: 'BACKUP_PUBLICATION_GATE_BUSY_OR_UNCERTAIN' });
    resume(); expect((await backup).ok).toBe(true);
    await db.batch([prepareDeletedAccountTombstone(db as unknown as D1Database, 'alice'), db.prepare("DELETE FROM app_users WHERE username='alice'")]);
    expect((await purgeDeletedAccountFromBackups(env, 'alice')).scrubFailed).toBe(0);
    const latest = await decryptBackupBytes(env, await (await bucket.get('backups/latest.abk'))!.arrayBuffer());
    expect(latest.tables.app_users).toEqual([]);
    expect(await db.prepare('SELECT * FROM backup_publication_gate').first()).toBeNull();
    expect((await runDailyBackup(env, { forceFull: true, consistent: true })).ok).toBe(true);
    const after = await decryptBackupBytes(env, await (await bucket.get('backups/latest.abk'))!.arrayBuffer());
    expect(after.tables.app_users).toEqual([]);
  } finally { await mf.dispose(); }
}, 30000);

it('retains a non-expiring gate after an uncertain R2 write, even if the write completes late', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], r2Buckets: ['IMAGES'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB'); const bucket = await mf.getR2Bucket('IMAGES');
    await db.exec("CREATE TABLE app_config(key TEXT PRIMARY KEY, value TEXT);\nCREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nINSERT INTO app_users VALUES(1, 'alice');");
    let late: (() => Promise<unknown>) | undefined;
    const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'publication-gate-test', IMAGES: {
      get: (key: string) => bucket.get(key), head: (key: string) => bucket.head(key), list: (opts: any) => bucket.list(opts), delete: (key: string) => bucket.delete(key),
      put: async (key: string, bytes: any, opts: any) => { late = () => bucket.put(key, bytes, opts); throw new Error('lost response'); },
    } };
    expect(await runDailyBackup(env, { forceFull: true, consistent: true })).toMatchObject({
      ok: false, error: 'BACKUP_PUBLICATION_GATE_UNCERTAIN',
      failure_code: 'BACKUP_PUBLICATION_GATE_UNCERTAIN', failure_stage: 'r2_snapshot_write',
    });
    expect(late).toBeDefined(); await late!();
    expect(await db.prepare('SELECT token FROM backup_publication_gate').first()).not.toBeNull();
    await expect(db.batch([prepareDeletedAccountTombstone(db as unknown as D1Database, 'alice'), db.prepare("DELETE FROM app_users WHERE username='alice'")])).rejects.toThrow();
    expect(await db.prepare('SELECT username FROM app_users').first()).toEqual({ username: 'alice' });
    expect(await runDailyBackup(env, { forceFull: true, consistent: true })).toMatchObject({ ok: false, error: 'BACKUP_PUBLICATION_GATE_BUSY_OR_UNCERTAIN' });
  } finally { await mf.dispose(); }
}, 30000);

it('exposes held gate status only to owners without exposing the token or releasing the gate', async () => {
  const { Hono } = await import('hono');
  const { registerBackupRoutes } = await import('../routes/backups');
  const { acquireBackupPublicationGate, releaseBackupPublicationGate } = await import('../lib/backupPublicationGate');
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB'); let owner = true;
    const app = new Hono<any>();
    registerBackupRoutes(app, { requireOwner: () => owner ? { ok: true, username: 'owner' } : { ok: false, response: new Response('denied', { status: 403 }) }, hmacSha256Hex: async () => '', writeAudit: async () => {}, purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }) });
    const status = () => app.request('/api/admin/backups/publication-status', {}, { DB: db });
    expect(await (await status()).json()).toEqual({ success: true, data: { held: false, started_at: null } });
    await acquireBackupPublicationGate(db as unknown as D1Database, 'synthetic-secret-token');
    const payload = await (await status()).json() as any;
    expect(payload.data).toEqual({ held: true, started_at: expect.any(String) });
    expect(JSON.stringify(payload)).not.toContain('synthetic-secret-token');
    owner = false; expect((await status()).status).toBe(403);
    expect(await db.prepare('SELECT token FROM backup_publication_gate').first()).toEqual({ token: 'synthetic-secret-token' });
    await releaseBackupPublicationGate(db as unknown as D1Database, 'synthetic-secret-token');
    owner = true; expect((await (await status()).json() as any).data).toEqual({ held: false, started_at: null });
  } finally { await mf.dispose(); }
}, 30000);
