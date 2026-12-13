import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recordBackupRunHistory } from '../lib/backupRunHistory';
const { DatabaseSync } = await import(['node:', 'sqlite'].join('')) as { DatabaseSync: new (path: string) => any };

function database() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../../migrations/0025_backup_run_history.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../../migrations/0026_backup_run_diagnostic_fields.sql', import.meta.url), 'utf8'));
  const db = { prepare(query: string) { let args: unknown[] = []; const stmt = { bind(...values: unknown[]) { args = values; return stmt; }, async run() { sql.prepare(query).run(...args); return { success: true }; } }; return stmt; } } as unknown as D1Database;
  return { sql, db };
}

describe('scheduled backup operational history', () => {
  it('records distinct outcomes and safe numeric metadata, never raw errors, keys or data', async () => {
    const { sql, db } = database();
    const base = { source: 'scheduled' as const, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), success: true, cooldown: false };
    await recordBackupRunHistory(db, { ...base, result: { changed_tables: 3, bytes: 42, backup_id: 'secret-key', data: 'private' } });
    await recordBackupRunHistory(db, { ...base, result: { skipped: true, bytes: -1 } });
    await recordBackupRunHistory(db, { ...base, cooldown: true, result: { skipped: true } });
    await recordBackupRunHistory(db, { ...base, success: false, result: { error: 'private exception' } });
    const rows = sql.prepare('SELECT * FROM backup_run_history ORDER BY id').all();
    expect(rows.map((r: any) => r.outcome)).toEqual(['created', 'unchanged', 'cooldown', 'failed']);
    expect(rows[0]).toMatchObject({ changed_tables: 3, bytes: 42 });
    expect(rows[1].bytes).toBeNull();
    expect(rows[1].skip_reason).toBe('unchanged');
    expect(rows[2].skip_reason).toBe('cooldown');
    expect(rows[3]).toMatchObject({ failure_code: 'BACKUP_SCHEDULED_JOB_FAILED', failure_stage: null });
    expect(JSON.stringify(rows)).not.toMatch(/secret-key|private/);
    sql.close();
  });
  it('prunes old history and cannot change the backup result when recording fails', async () => {
    const { sql, db } = database();
    sql.exec("INSERT INTO backup_run_history(source,started_at,finished_at,outcome) VALUES ('scheduled','2000-01-01T00:00:00.000Z','2000-01-01T00:00:00.000Z','failed')");
    const now = new Date().toISOString();
    expect(await recordBackupRunHistory(db, { source: 'scheduled', startedAt: now, finishedAt: now, success: true, cooldown: false })).toBe(true);
    expect(sql.prepare('SELECT count(*) AS n FROM backup_run_history').get().n).toBe(1);
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    sql.close();
    expect(await recordBackupRunHistory(db, { source: 'scheduled', startedAt: now, finishedAt: now, success: false, cooldown: false })).toBe(false);
    expect(log).toHaveBeenCalledWith('backup_history_write_unavailable');
    log.mockRestore();
  });
});

it('protects history with cron authentication and returns only selected fields', async () => {
  const { Hono } = await import('hono');
  const { registerBackupRoutes } = await import('../routes/backups');
  const app = new Hono<{ Bindings: any }>();
  registerBackupRoutes(app, { requireOwner: () => ({ ok: false, response: new Response(null, { status: 403 }) }), hmacSha256Hex: async () => '', writeAudit: async () => {}, purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }) });
  const statements: string[] = [];
  const historyRow = { source: 'scheduled', started_at: '2026-12-12T04:00:00.000Z', finished_at: '2026-12-12T04:01:00.000Z', outcome: 'failed', changed_tables: null, bytes: null };
  const env = { CRON_SECRET: 'test-secret', DB: { prepare(query: string) { statements.push(query); return { all: async () => ({ success: true, results: [historyRow] }) }; } } };
  expect((await app.request('/api/cron/backup-history', {}, env)).status).toBe(401);
  const res = await app.request('/api/cron/backup-history', { headers: { Authorization: 'Bearer test-secret' } }, env);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ success: true, data: [{ ...historyRow, failure_code: null, failure_stage: null, skip_reason: null }], truncated: false, limit: 50 });
  expect(statements[0]).toContain('LIMIT 51');
  expect(statements[0]).not.toContain('SELECT *');
  const badEnv = { ...env, DB: { prepare() { throw new Error('secret detail'); } } };
  const failure = await app.request('/api/cron/backup-history', { headers: { Authorization: 'Bearer test-secret' } }, badEnv);
  expect(failure.status).toBe(503);
  expect(await failure.text()).not.toContain('secret detail');
});

it('serves the same bounded, sanitized history to owner Settings without cron credentials', async () => {
  const { Hono } = await import('hono');
  const { registerBackupRoutes } = await import('../routes/backups');
  const app = new Hono<{ Bindings: any }>();
  registerBackupRoutes(app, { requireOwner: () => ({ ok: true, username: 'owner' }), hmacSha256Hex: async () => '', writeAudit: async () => {}, purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }) });
  const statements: string[] = [];
  const row = { source: 'scheduled', started_at: '2026-12-12T04:00:00.000Z', finished_at: '2026-12-12T04:01:00.000Z', outcome: 'failed', changed_tables: 0, bytes: 0, backup_id: 'must-not-be-returned', error: 'private details' };
  const env = { DB: { prepare(query: string) { statements.push(query); return { all: async () => ({ success: true, results: [row] }) }; } } };
  const response = await app.request('/api/admin/backup-history', {}, env);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(await response.json()).toEqual({ success: true, data: [{ source: 'scheduled', started_at: row.started_at, finished_at: row.finished_at, outcome: 'failed', changed_tables: 0, bytes: 0, failure_code: null, failure_stage: null, skip_reason: null }], truncated: false, limit: 50 });
  expect(statements[0]).toContain('LIMIT 51');
  expect(statements[0]).not.toContain('backup_id');

  const deniedApp = new Hono<{ Bindings: any }>();
  registerBackupRoutes(deniedApp, { requireOwner: () => ({ ok: false, response: new Response(null, { status: 403 }) }), hmacSha256Hex: async () => '', writeAudit: async () => {}, purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }) });
  expect((await deniedApp.request('/api/admin/backup-history', {}, env)).status).toBe(403);
});
