import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { DemoD1, type DemoTransport } from '../lib/demo/demoD1';
import { runInDataScope } from '../lib/dataScope';
import { trustDevice } from '../lib/authHelpers';
import { execScript, runBatch, runStatement, type SqlBackend, type SqlValue, type WireStatement } from '../lib/demo/sqlEngine';

function makeSqliteBackend(sqlite: DatabaseSync): SqlBackend {
  return {
    run(sql, params) {
      const statement = sqlite.prepare(sql);
      const columns = (statement.columns?.() || []).map((column: { name: string }) => column.name);
      const rows = statement.all(...(params as never[])) as Record<string, unknown>[];
      return {
        columns,
        rows: rows.map(row => columns.map(column => (row[column] ?? null) as SqlValue)),
      };
    },
    transaction(fn) {
      sqlite.exec('SAVEPOINT trust_device_demo_test');
      try {
        const result = fn();
        sqlite.exec('RELEASE trust_device_demo_test');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK TO trust_device_demo_test');
        sqlite.exec('RELEASE trust_device_demo_test');
        throw error;
      }
    },
  };
}

it('retries missing trusted_devices login and logout columns after demo schemaOnce has completed', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const backend = makeSqliteBackend(sqlite);
  let failDeviceColumnAdds = true;
  const isRetryColumn = (sql: string) =>
    /^\s*ALTER TABLE trusted_devices ADD COLUMN (?:username|user_agent|resume_until)\b/i.test(sql);

  const transport: DemoTransport = async (op, payload) => {
    try {
      if (op === 'exec') {
        return { ok: true, count: execScript(backend, String((payload as { sql: string }).sql)).count };
      }
      if (op === 'batch') {
        const statements = (payload as { statements: WireStatement[] }).statements;
        if (failDeviceColumnAdds && statements.some(statement => isRetryColumn(statement.sql))) {
          return { ok: false, error: 'temporary schema write failure' };
        }
        return { ok: true, results: runBatch(backend, statements) };
      }

      const statement = payload as WireStatement;
      if (failDeviceColumnAdds && isRetryColumn(statement.sql)) {
        return { ok: false, error: 'temporary schema write failure' };
      }
      return { ok: true, result: runStatement(backend, statement.sql, statement.params || []) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
  const db = new DemoD1(transport, 'trusted-device-retry') as unknown as D1Database;
  const scope = `demo:trusted-device-retry:${crypto.randomUUID()}`;

  try {
    await runInDataScope(scope, async () => {
      // An older demo actor already has the table, but lacks the columns used
      // by trustDevice and the voluntary-logout resume UPDATE. The upgrades fail transiently.
      await db.prepare(`CREATE TABLE trusted_devices (
        fingerprint TEXT PRIMARY KEY,
        last_ip TEXT DEFAULT '',
        last_seen TEXT DEFAULT (datetime('now'))
      )`).run();

      await expect(trustDevice(db, 'device-fp', '203.0.113.7', 'demo-user', 'Demo Browser'))
        .rejects.toThrow(/username/);

      // ensureSecurityTables has now been memoized. trustDevice must still retry
      // all three columns rather than trusting the incomplete schemaOnce.
      failDeviceColumnAdds = false;
      await expect(trustDevice(db, 'device-fp', '203.0.113.7', 'demo-user', 'Demo Browser')).resolves.toBeUndefined();
      // Match the logout's write to verify resume_until is ready before use.
      await db.prepare(`UPDATE trusted_devices SET resume_until = datetime('now', '+30 days') WHERE fingerprint = ? AND lower(username) = ?`)
        .bind('device-fp', 'demo-user').run();
    });

    const columns = new Set((sqlite.prepare('PRAGMA table_info(trusted_devices)').all() as { name: string }[]).map(row => row.name));
    expect(columns.has('username')).toBe(true);
    expect(columns.has('user_agent')).toBe(true);
    expect(columns.has('resume_until')).toBe(true);
    expect(sqlite.prepare('SELECT username, user_agent FROM trusted_devices WHERE fingerprint = ?').get('device-fp'))
      .toEqual({ username: 'demo-user', user_agent: 'Demo Browser' });
    expect((sqlite.prepare('SELECT resume_until FROM trusted_devices WHERE fingerprint = ?').get('device-fp') as { resume_until: string }).resume_until)
      .not.toBe('');
  } finally {
    sqlite.close();
  }
});
