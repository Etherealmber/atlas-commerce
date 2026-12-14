import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { authQrActions, migrateAuthQrDb } from '../../services/rivet-actors/auth-qr.js';

function makeActorDb() {
  const sqlite = new DatabaseSync(':memory:');
  const execute = async (sql: string, ...params: unknown[]): Promise<any[]> => {
    const statement = sqlite.prepare(sql);
    if (/^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql)) {
      return statement.all(...(params as any[])).map((row: any) => ({ ...row }));
    }
    statement.run(...(params as any[]));
    return [];
  };
  const database = {
    execute,
    async transaction<T>(operation: (tx: { execute: typeof execute }) => Promise<T>): Promise<T> {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await operation(database);
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { database, sqlite };
}

function context(database: ReturnType<typeof makeActorDb>['database']) {
  return { db: database } as any;
}

describe('Rivet authQr actor actions', () => {
  const opened: DatabaseSync[] = [];
  afterEach(() => {
    for (const sqlite of opened.splice(0)) sqlite.close();
  });

  async function makeDb() {
    const made = makeActorDb();
    opened.push(made.sqlite);
    await migrateAuthQrDb(made.database);
    return made;
  }

  it('claims, binds, approves and consumes a browser QR exactly once', async () => {
    const { database } = await makeDb();
    const c = context(database);
    const now = 1_800_000_000_000;
    const token = 'a'.repeat(48);

    const created = await authQrActions.create(c, {
      token, username: '', role: '', created_by: 'pc-login', expires_at: now + 60_000, now,
    });
    expect(created).toMatchObject({ ok: true, data: { token, status: 'pending', created_by: 'pc-login' } });

    const claimed = await authQrActions.claim(c, {
      token, fingerprint: 'phone-fp', user_agent: 'Phone browser', ip: '203.0.113.1', now: now + 1,
    });
    expect(claimed).toMatchObject({ ok: true, data: { status: 'claimed', claim_fingerprint: 'phone-fp' } });
    expect(await authQrActions.claim(c, {
      token, fingerprint: 'other-phone', user_agent: '', ip: '', now: now + 2,
    })).toMatchObject({ ok: false, code: 'OTHER_DEVICE' });

    expect(await authQrActions.bindPhone(c, {
      token, username: 'alice', role: 'user', fingerprint: 'phone-fp', user_agent: 'Phone browser', ip: '203.0.113.1', confirm: true, now: now + 3,
    })).toMatchObject({ ok: true, data: { status: 'approved', username: 'alice', role: 'user' } });
    expect(await authQrActions.consume(c, { token, fingerprint: 'different-device', now: now + 4 })).toMatchObject({
      ok: true, data: { status: 'consumed', username: 'alice' },
    });
    expect(await authQrActions.consume(c, { token, fingerprint: 'phone-fp', now: now + 5 })).toMatchObject({ ok: false, code: 'USED' });
  });

  it('keeps desktop-v3 state in Rivet and makes qr/start idempotent by request id', async () => {
    const { database } = await makeDb();
    const c = context(database);
    const now = 1_800_000_000_000;
    const requestId = 'r'.repeat(64);
    const token = 'b'.repeat(64);

    const first = await authQrActions.create(c, {
      token, username: '', role: '', created_by: 'desktop-v3', request_id: requestId, expires_at: now + 120_000, now,
    });
    const retry = await authQrActions.create(c, {
      token: 'c'.repeat(64), username: '', role: '', created_by: 'desktop-v3', request_id: requestId, expires_at: now + 120_000, now: now + 1,
    });
    expect(first).toMatchObject({ ok: true, data: { token, request_id: requestId, status: 'pending' } });
    expect(retry).toMatchObject({ ok: true, data: { token, request_id: requestId, expires_at: now + 120_000 } });

    expect(await authQrActions.bindPhone(c, {
      token, username: 'alice', role: 'secretaire', fingerprint: 'phone-fp', user_agent: '', ip: '', confirm: true, now: now + 2,
    })).toMatchObject({ ok: true, data: { status: 'approved', username: 'alice', role: 'secretaire' } });
    const input = { request_id: requestId, token, username: 'alice', role: 'secretaire' };
    expect(await authQrActions.consumeDesktopV3(c, { ...input, now: now + 3 })).toMatchObject({ ok: false, code: 'NOT_APPROVED' });
    expect(await authQrActions.reserveDesktopV3(c, { ...input, now: now + 4 })).toMatchObject({ ok: true, data: { status: 'approved' } });
    expect(await authQrActions.deny(c, { token, username: 'admin', role: 'owner', now: now + 5 })).toMatchObject({ ok: false, code: 'USED' });
    expect(await authQrActions.consumeDesktopV3(c, { ...input, now: now + 6 })).toMatchObject({ ok: true, data: { status: 'consumed' } });
    expect(await authQrActions.consumeDesktopV3(c, { ...input, now: now + 7 })).toMatchObject({ ok: false, code: 'USED' });
  });

  it('keeps a reserved desktop exchange retryable through the short expiry grace window', async () => {
    const { database } = await makeDb();
    const c = context(database);
    const now = 1_800_000_000_000;
    const requestId = 'g'.repeat(64);
    const token = 'f'.repeat(64);
    const expiresAt = now + 60_000;
    const input = { request_id: requestId, token, username: 'alice', role: 'secretaire' };

    await authQrActions.create(c, {
      token, username: '', role: '', created_by: 'desktop-v3', request_id: requestId, expires_at: expiresAt, now,
    });
    await authQrActions.bindPhone(c, {
      token, username: 'alice', role: 'secretaire', fingerprint: 'phone-fp', user_agent: '', ip: '', confirm: true, now: now + 1,
    });
    expect(await authQrActions.reserveDesktopV3(c, { ...input, now: expiresAt - 1 }))
      .toMatchObject({ ok: true, data: { status: 'approved' } });
    expect(await authQrActions.getByRequestId(c, { request_id: requestId, now: expiresAt + 1 }))
      .toMatchObject({ ok: true, data: { status: 'approved', exchange_reserved: true } });
    expect(await authQrActions.deny(c, {
      token, username: 'admin', role: 'owner', now: expiresAt + 2,
    })).toMatchObject({ ok: false, code: 'USED' });
    expect(await authQrActions.consumeDesktopV3(c, {
      ...input, now: expiresAt + 30_000,
    })).toMatchObject({ ok: true, data: { status: 'consumed' } });
  });

  it('adds the exchange reservation column to an existing Actor schema', async () => {
    const made = makeActorDb();
    opened.push(made.sqlite);
    await made.database.execute(`CREATE TABLE atlas_auth_qr_sessions (
      token TEXT PRIMARY KEY, username TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL,
      status TEXT NOT NULL, claim_fingerprint TEXT NOT NULL DEFAULT '', claim_ua TEXT NOT NULL DEFAULT '', claim_ip TEXT NOT NULL DEFAULT '',
      expires_at INTEGER NOT NULL, consumed_at INTEGER, created_at INTEGER NOT NULL, request_id TEXT UNIQUE
    )`);

    await migrateAuthQrDb(made.database);
    const columns = await made.database.execute('PRAGMA table_info(atlas_auth_qr_sessions)');
    expect(columns.some((column: any) => column.name === 'exchange_reserved_at')).toBe(true);
  });

  it('expires sessions in the actor and rejects stale claims without D1', async () => {
    const { database, sqlite } = await makeDb();
    const c = context(database);
    const now = 1_800_000_000_000;
    const token = 'd'.repeat(48);
    await authQrActions.create(c, {
      token, username: 'alice', role: 'user', created_by: 'alice', expires_at: now + 1_000, now,
    });

    expect(await authQrActions.get(c, { token, now: now + 1_000 })).toMatchObject({
      ok: true, data: { status: 'expired' },
    });
    expect(await authQrActions.claim(c, {
      token, fingerprint: 'phone-fp', user_agent: '', ip: '', now: now + 1_001,
    })).toMatchObject({ ok: false, code: 'EXPIRED' });
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='qr_login_sessions'").get()).toMatchObject({ count: 0 });
  });
});
