import { expect, it } from 'vitest';
import { Hono } from 'hono';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { registerUsersAdminRoutes } from '../routes/usersAdmin';
import { prepareDeletedAccountTombstone } from '../routes/backups';
import { ensureBackupPublicationGate } from '../lib/backupPublicationGate';

it('blocks reuse atomically on both creation paths and fails closed on invalid tombstones', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await ensureBackupPublicationGate(db as unknown as D1Database);
    await db.exec('CREATE TABLE app_config(key TEXT PRIMARY KEY, value TEXT);\nCREATE TABLE app_users(id INTEGER PRIMARY KEY AUTOINCREMENT,username TEXT UNIQUE,password_hash TEXT,password_salt TEXT,role TEXT,display_name TEXT,created_by TEXT,email TEXT,active INTEGER DEFAULT 1);');
    const app = new Hono<any>();
    registerUsersAdminRoutes(app as any, {
      requireOwner: () => ({ ok: true, username: 'owner' }), checkConfirmPassword: async () => ({ ok: true }),
      getOwnerUsername: () => 'owner', normalizePassword: (s: string) => s, ensureSecurityTables: async () => {},
      randomChallenge: () => 'salt-salt-salt-salt', hashUserPassword: async () => 'hash', writeAudit: async () => {},
    } as any);
    const env: any = { DB: db };
    const create = (username: string, role = 'user') => app.request('/api/admin/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: '123456', role }) }, env);
    await db.prepare('INSERT INTO app_config VALUES (?, ?)').bind('deleted_accounts_tombstones', JSON.stringify(['  ALICE\u00a0'])).run();
    const rejected = await create('alice');
    expect(rejected.status).toBe(409);
    expect((await rejected.json() as any).code).toBe('USERNAME_DELETED');
    env.ENVIRONMENT = 'production'; env.AGENT_QUOTA_PROVISIONING = 'supabase'; env.AGENT_QUOTA_NAMESPACE = 'a'.repeat(32);
    expect((await create('alice')).status).toBe(409);
    expect((await db.prepare('SELECT * FROM agent_quota_onboarding').all()).results).toEqual([]);
    env.AGENT_QUOTA_PROVISIONING = 'off';
    for (const bad of [null, 'bad', '{}', '[null]', JSON.stringify(['\t']), JSON.stringify(['K'])]) {
      await db.prepare('UPDATE app_config SET value = ?').bind(bad).run();
      expect((await create('bob')).status).toBe(503);
      expect(await db.prepare('SELECT id FROM app_users WHERE username = ?').bind('bob').first()).toBeNull();
    }
    await db.prepare('UPDATE app_config SET value = ?').bind('[]').run();
    expect((await create('bob')).status).toBe(200);
    for (let i = 0; i < 10; i++) {
      const username = `race${i}`;
      const [response] = await Promise.all([
        create(username),
        db.batch([prepareDeletedAccountTombstone(db, username), db.prepare('DELETE FROM app_users WHERE username = ?').bind(username)]),
      ]);
      expect([200, 409]).toContain(response.status);
      expect(await db.prepare('SELECT id FROM app_users WHERE username = ?').bind(username).first()).toBeNull();
      const row: any = await db.prepare('SELECT value FROM app_config').first();
      expect(JSON.parse(row.value)).toContain(username);
    }
  } finally { await mf.dispose(); }
}, 30000);
