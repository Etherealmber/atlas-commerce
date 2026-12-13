import { describe, expect, it, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

// Legacy fake-D1 tests model backup content, not publication arbitration.
// The disposable workerd gate suite exercises the real D1 gate.
vi.mock('../lib/backupPublicationGate', () => ({
  ensureBackupPublicationGate: async () => {}, acquireBackupPublicationGate: async () => {}, releaseBackupPublicationGate: async () => {},
}));

describe('R2 agent conversation handling & backup cron D1 read reduction', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('POST /api/cron/backup-execute skips redundant D1 table dumps when no business mutation occurred', async () => {
    const { registerBackupRoutes } = await import('../routes/backups');
    const app = new Hono<{ Bindings: any }>();
    registerBackupRoutes(app, {
      requireOwner: () => ({ ok: true, username: 'owner' }),
      hmacSha256Hex: async () => 'hmac',
      writeAudit: async () => {},
      purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }),
    });

    const kvStore = new Map<string, string>();
    const uploads = new Map<string, Date>();
    let d1Queries = 0;
    const env = {
      CRON_SECRET: 'cron-secret',
      BACKUP_ENCRYPTION_KEY: 'bkp-secret',
      CACHE: {
        get: async (k: string, type?: string) => {
          const v = kvStore.get(k);
          if (v === undefined) return null;
          return type === 'json' ? JSON.parse(v) : v;
        },
        put: async (k: string, v: string) => {
          kvStore.set(k, v);
        },
      },
      IMAGES: {
        list: async () => ({ objects: [], truncated: false }),
        put: async (k: string) => { uploads.set(k, new Date()); },
        head: async (k: string) => (uploads.has(k) ? { key: k, uploaded: uploads.get(k) } : null),
      },
      DB: {
        batch: async (stmts: any[]) => Promise.all(stmts.map(s => s.all())),
        prepare: (sql: string) => {
          if (!sql.includes('backup_run_history')) d1Queries++;
          return {
            all: async () => ({ results: [] }),
            first: async () => null,
            run: async () => ({ success: true }),
            bind: () => ({
              all: async () => ({ results: [] }),
              first: async () => null,
              run: async () => ({ success: true }),
            }),
          };
        },
      },
    };

    const run1 = await app.request(
      '/api/cron/backup-execute',
      { method: 'POST', headers: { Authorization: 'Bearer cron-secret' } },
      env as any,
    );
    expect(run1.status).toBe(200);
    const j1 = (await run1.json()) as any;
    expect(j1.skipped).toBe(false);
    expect(j1.message).not.toContain('conversations agent');
    const queriesOnFirstRun = d1Queries;
    expect(queriesOnFirstRun).toBeGreaterThan(0);

    const run2 = await app.request(
      '/api/cron/backup-execute',
      { method: 'POST', headers: { Authorization: 'Bearer cron-secret' } },
      env as any,
    );
    expect(run2.status).toBe(200);
    const j2 = (await run2.json()) as any;
    expect(j2.skipped).toBe(true);
    expect(d1Queries).toBe(queriesOnFirstRun);

    // A business write wipes the generation-versioned cache; the 12 h cadence
    // must still hold (it used to re-read every table on the next cron call).
    const { bumpCacheGen } = await import('../lib/cache');
    await bumpCacheGen(env.CACHE as any);
    const run3 = await app.request(
      '/api/cron/backup-execute',
      { method: 'POST', headers: { Authorization: 'Bearer cron-secret' } },
      env as any,
    );
    expect(((await run3.json()) as any).skipped).toBe(true);
    expect(d1Queries).toBe(queriesOnFirstRun);

    // Past the cooldown the next cron call runs again.
    uploads.set('backups/v5/index.abk', new Date(Date.now() - 12 * 3600 * 1000));
    const run4 = await app.request(
      '/api/cron/backup-execute',
      { method: 'POST', headers: { Authorization: 'Bearer cron-secret' } },
      env as any,
    );
    expect(((await run4.json()) as any).skipped).toBe(false);
    expect(d1Queries).toBeGreaterThan(queriesOnFirstRun);
  });

  it('runDailyBackup detects edits and deletes even when the maximum ID is unchanged', async () => {
    const { runDailyBackup, decryptBackupBytes } = await import('../routes/backups');
    const r2Store = new Map<string, { bytes: Uint8Array; uploaded: Date; metadata?: Record<string, string> }>();
    let movementRows = [
      { id: 1, product_id: 10, type: 'in', quantity: 5, created_at: '2026-10-01T00:00:00Z' },
      { id: 2, product_id: 10, type: 'in', quantity: 7, created_at: '2026-10-01T00:00:00Z' },
    ];
    const queries: string[] = [];
    let failLatest = false;
    let includeMovements = true;

    const env = {
      BACKUP_ENCRYPTION_KEY: 'bkp-secret-incremental',
      IMAGES: {
        get: async (k: string) => {
          const entry = r2Store.get(k);
          if (!entry) return null;
          return { arrayBuffer: async () => entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength) };
        },
        head: async (k: string) => (r2Store.has(k) ? { key: k, size: r2Store.get(k)!.bytes.length, customMetadata: r2Store.get(k)!.metadata } : null),
        put: async (k: string, data: Uint8Array, options?: { customMetadata?: Record<string, string> }) => {
          if (failLatest && k === 'backups/latest.abk') throw new Error('injected latest failure');
          r2Store.set(k, { bytes: new Uint8Array(data), uploaded: new Date(), metadata: options?.customMetadata });
        },
        list: async ({ prefix = '' }: { prefix?: string }) => ({
          objects: [...r2Store.keys()]
            .filter((k) => k.startsWith(prefix))
            .map((k) => ({ key: k, size: r2Store.get(k)!.bytes.length, uploaded: r2Store.get(k)!.uploaded })),
          truncated: false,
        }),
      },
      DB: {
        prepare: (sql: string) => {
          queries.push(sql);
          const exec = (binds: any[] = []) => ({
            all: async () => {
              if (sql.includes(`sqlite_master`)) {
                return { results: [{ name: 'products' }, ...(includeMovements ? [{ name: 'stock_movements' }] : []), { name: 'app_config' }] };
              }
              if (sql.includes('FROM stock_movements WHERE id > ?')) {
                const afterId = Number(binds[0] || 0);
                return { results: movementRows.filter((r) => r.id > afterId) };
              }
              if (sql.includes('FROM stock_movements')) return { results: [...movementRows] };
              if (sql.includes('FROM products')) return { results: [{ id: 10, name: 'Marbre' }] };
              return { results: [] };
            },
            first: async () => {
              if (sql.includes('MAX(id)') && sql.includes('stock_movements')) {
                return { max_id: movementRows[movementRows.length - 1]?.id || 0 };
              }
              return null;
            },
            run: async () => ({ success: true }),
          });
          return {
            ...exec(),
            bind: (...args: any[]) => exec(args),
          };
        },
      },
    };

    const first = await runDailyBackup(env);
    expect(first.ok).toBe(true);
    expect(first.skipped).toBe(false);
    expect(r2Store.has('backups/v5/index.abk')).toBe(true);
    expect(r2Store.has('backups/v5/tables/stock_movements.abk')).toBe(true);

    queries.length = 0;
    const second = await runDailyBackup(env);
    expect(second.ok).toBe(true);
    expect(second.skipped).toBe(true);
    expect(second.changed_tables).toBe(0);
    expect(r2Store.has('backups/v5/checked')).toBe(true);
    const { lastBackupRunAt } = await import('../routes/backups');
    const indexTime = r2Store.get('backups/v5/index.abk')!.uploaded;
    r2Store.get('backups/v5/checked')!.uploaded = new Date(indexTime.getTime() + 1000);
    const originalHead = env.IMAGES.head;
    env.IMAGES.head = async (k: string) => r2Store.has(k) ? { key: k, size: r2Store.get(k)!.bytes.length, uploaded: r2Store.get(k)!.uploaded, customMetadata: r2Store.get(k)!.metadata } : null;
    expect(await lastBackupRunAt(env)).toBe(indexTime.getTime() + 1000);
    env.IMAGES.head = originalHead;
    // Older rows can be edited or removed while the maximum ID stays the
    // same. Both changes must appear in the next snapshot.
    expect(queries.some((q) => q.includes('SELECT * FROM stock_movements LIMIT'))).toBe(true);
    expect(queries.some((q) => q.includes('SELECT COALESCE(MAX(id)'))).toBe(false);
    movementRows = [{ ...movementRows[1], quantity: 9 }];
    queries.length = 0;
    const third = await runDailyBackup(env);
    expect(third.ok).toBe(true);
    expect(third.skipped).toBe(false);
    expect(third.changed_tables).toBe(1);
    expect(queries.some((q) => q.includes('SELECT * FROM stock_movements LIMIT'))).toBe(true);
    const latestObj = r2Store.get('backups/latest.abk')!;
    const decrypted = await decryptBackupBytes(env, latestObj.bytes);
    expect(decrypted.tables.stock_movements).toEqual(movementRows);

    // A failed latest upload must not make the next run treat the failed
    // snapshot as current, even though its per-table chunk was already written.
    movementRows.push({ id: 3, product_id: 10, type: 'in', quantity: 1, created_at: '2026-10-03T00:00:00Z' });
    failLatest = true;
    expect((await runDailyBackup(env)).ok).toBe(false);
    failLatest = false;
    const retry = await runDailyBackup(env);
    expect(retry.ok).toBe(true);
    expect(retry.skipped).toBe(false);
    const restored = await decryptBackupBytes(env, r2Store.get('backups/latest.abk')!.bytes);
    expect(restored.tables.stock_movements.map((r: any) => r.id)).toEqual([2, 3]);
    includeMovements = false;
    const schemaChange = await runDailyBackup(env);
    expect(schemaChange).toMatchObject({ ok: true, skipped: false, changed_tables: 1 });
    const afterDrop = await decryptBackupBytes(env, r2Store.get('backups/latest.abk')!.bytes);
    expect(afterDrop.tables.stock_movements).toEqual({ error: 'table_missing_or_skip' });
  });

  it('purgeDeletedAccountFromBackups scrubs deleted users from existing backups and blocks restore resurrection', async () => {
    const {
      runDailyBackup,
      purgeDeletedAccountFromBackups,
      decryptBackupBytes,
      restoreFromBackupPayload,
    } = await import('../routes/backups');
    const { DatabaseSync } = await import('node:sqlite');
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE backup_publication_gate (slot INTEGER PRIMARY KEY, token TEXT, started_at TEXT);
      CREATE TABLE app_config (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE app_users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT, role TEXT, password_hash TEXT, active INTEGER);
      CREATE TABLE employees (id INTEGER PRIMARY KEY, name TEXT, user_username TEXT, badge_code TEXT);
      INSERT INTO employees VALUES (1, 'Employee A', 'alice', 'badge-a'), (2, 'Employee B', 'bob', 'badge-b');
      CREATE TABLE trusted_devices (fingerprint TEXT PRIMARY KEY, username TEXT);
      CREATE TABLE webauthn_credentials (id TEXT PRIMARY KEY, username TEXT);
      INSERT INTO app_users (username, role, password_hash, active) VALUES ('alice', 'stock', 'hash-a', 1), ('bob', 'admin', 'hash-b', 1);
      INSERT INTO trusted_devices (fingerprint, username) VALUES ('fp-a', 'alice'), ('fp-b', 'bob');
      INSERT INTO webauthn_credentials (id, username) VALUES ('cred-a', 'alice');
    `);

    const wrapD1 = () => ({
      prepare: (sql: string) => {
        const exec = (args: any[] = []) => ({
          all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
          first: async () => sqlite.prepare(sql).get(...args) ?? null,
          run: async () => sqlite.prepare(sql).run(...args),
        });
        return { ...exec(), bind: (...args: any[]) => exec(args) };
      },
    });

    const r2Store = new Map<string, { bytes: Uint8Array; uploaded: Date }>();
    r2Store.set('agent-chats/v2/alice/t1.conv', { bytes: new Uint8Array([1, 2, 3]), uploaded: new Date() });
    r2Store.set('agent-chats/v2/bob/t1.conv', { bytes: new Uint8Array([4, 5, 6]), uploaded: new Date() });

    const env = {
      BACKUP_ENCRYPTION_KEY: 'bkp-secret-scrub',
      DB: wrapD1(),
      IMAGES: {
        get: async (k: string) => {
          const entry = r2Store.get(k);
          if (!entry) return null;
          return { etag: Buffer.from(entry.bytes).toString('base64'), arrayBuffer: async () => entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength) };
        },
        head: async (k: string) => (r2Store.has(k) ? { key: k, size: r2Store.get(k)!.bytes.length } : null),
        put: async (k: string, data: Uint8Array, opts?: any) => {
          if (opts?.onlyIf && (!r2Store.has(k) || opts.onlyIf.etagMatches !== Buffer.from(r2Store.get(k)!.bytes).toString('base64'))) return null;
          r2Store.set(k, { bytes: new Uint8Array(data), uploaded: new Date() });
          return { key: k };
        },
        delete: async (k: string) => {
          r2Store.delete(k);
        },
        list: async ({ prefix = '' }: { prefix?: string }) => ({
          objects: [...r2Store.keys()]
            .filter((k) => k.startsWith(prefix))
            .map((k) => ({ key: k, size: r2Store.get(k)!.bytes.length, uploaded: r2Store.get(k)!.uploaded })),
          truncated: false,
        }),
      },
    };

    // Snapshot while alice still exists
    const snapBefore = await runDailyBackup(env, { forceFull: true });
    expect(snapBefore.ok).toBe(true);
    const oldSnapshotBytes = new Uint8Array(r2Store.get('backups/latest.abk')!.bytes);

    // Delete alice + scrub backups
    sqlite.exec(`DELETE FROM app_users WHERE username='alice'; DELETE FROM trusted_devices WHERE username='alice'; DELETE FROM webauthn_credentials WHERE username='alice';`);
    const purgeRes = await purgeDeletedAccountFromBackups(env, 'alice');
    expect(purgeRes.scrubbed).toBeGreaterThan(0);
    expect(r2Store.has('agent-chats/v2/alice/t1.conv')).toBe(false);
    expect(r2Store.has('agent-chats/v2/bob/t1.conv')).toBe(true);

    // Existing latest.abk & incremental chunk no longer contain alice, but keep bob
    const latestAfter = await decryptBackupBytes(env, r2Store.get('backups/latest.abk')!.bytes);
    expect(latestAfter.tables.app_users.map((u: any) => u.username)).toEqual(['bob']);
    expect(latestAfter.tables.trusted_devices.map((d: any) => d.username)).toEqual(['bob']);
    expect(latestAfter.tables.webauthn_credentials).toEqual([]);
    expect(latestAfter.tables.employees).toEqual([{ id: 1, name: 'Employee A', user_username: '', badge_code: '' }, { id: 2, name: 'Employee B', user_username: 'bob', badge_code: 'badge-b' }]);
    const employeesChunk = await decryptBackupBytes(env, r2Store.get('backups/v5/tables/employees.abk')!.bytes);
    expect(employeesChunk.rows).toEqual(latestAfter.tables.employees);
    expect(latestAfter.r2_object_keys).not.toContain('agent-chats/v2/alice/t1.conv');

    // Even restoring the pre-deletion oldSnapshotBytes will NOT resurrect alice due to tombstones
    const oldPayload = await decryptBackupBytes(env, oldSnapshotBytes);
    await restoreFromBackupPayload(env.DB as any, oldPayload);
    const usersInDb = sqlite.prepare(`SELECT username FROM app_users ORDER BY username`).all() as any[];
    expect(usersInDb.map((u) => u.username)).toEqual(['bob']);
  });

  it('writes compressed ABK2 backups and purgeExpiredBackups preserves at least 2 snapshots while purging >7d and stale restore-work', async () => {
    const { runDailyBackup, purgeExpiredBackups } = await import('../routes/backups');
    const r2Store = new Map<string, { bytes: Uint8Array; uploaded: Date }>();
    const now = Date.now();
    // Six snapshots across the current and legacy prefixes are older than
    // seven days -> keep the two newest globally, delete the other four.
    r2Store.set('backups/30m/atlas-1.abk', { bytes: new Uint8Array([1]), uploaded: new Date(now - 12 * 86400_000) });
    r2Store.set('backups/30m/atlas-2.abk', { bytes: new Uint8Array([2]), uploaded: new Date(now - 10 * 86400_000) });
    r2Store.set('backups/30m/atlas-3.abk', { bytes: new Uint8Array([3]), uploaded: new Date(now - 9 * 86400_000) });
    r2Store.set('backups/30m/atlas-4.abk', { bytes: new Uint8Array([4]), uploaded: new Date(now - 8 * 86400_000) });
    r2Store.set('backups/snapshots/atlas-5.abk', { bytes: new Uint8Array([5]), uploaded: new Date(now - 8.5 * 86400_000) });
    r2Store.set('backups/snapshots/atlas-6.abk', { bytes: new Uint8Array([6]), uploaded: new Date(now - 7.5 * 86400_000) });
    r2Store.set('backups/pre-revert/old.abk', { bytes: new Uint8Array([5]), uploaded: new Date(now - 9 * 86400_000) });
    r2Store.set('backups/restore-work/stale.abk', { bytes: new Uint8Array([6]), uploaded: new Date(now - 36 * 3600_000) });
    r2Store.set('backups/restore-work/active.abk', { bytes: new Uint8Array([7]), uploaded: new Date(now - 2 * 3600_000) });

    const env = {
      BACKUP_ENCRYPTION_KEY: 'bkp-abk2-test',
      DB: {
        prepare: () => ({
          all: async () => ({ results: [{ name: 'products' }] }),
          first: async () => null,
          run: async () => ({ success: true }),
        }),
      },
      IMAGES: {
        get: async (k: string) => {
          const entry = r2Store.get(k);
          if (!entry) return null;
          return { arrayBuffer: async () => entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength) };
        },
        head: async (k: string) => (r2Store.has(k) ? { key: k, size: r2Store.get(k)!.bytes.length } : null),
        put: async (k: string, data: Uint8Array) => {
          r2Store.set(k, { bytes: new Uint8Array(data), uploaded: new Date() });
        },
        delete: async (k: string) => { r2Store.delete(k); },
        list: async ({ prefix = '' }: { prefix?: string }) => ({
          objects: [...r2Store.keys()]
            .filter((k) => k.startsWith(prefix))
            .map((k) => ({ key: k, size: r2Store.get(k)!.bytes.length, uploaded: r2Store.get(k)!.uploaded })),
          truncated: false,
        }),
      },
    };

    const purgeRes = await purgeExpiredBackups(env);
    expect(purgeRes.deleted).toBe(6); // four old snapshots across both prefixes + pre-revert/old + stale restore-work
    expect(r2Store.has('backups/30m/atlas-3.abk')).toBe(false);
    expect(r2Store.has('backups/30m/atlas-4.abk')).toBe(true);
    expect(r2Store.has('backups/snapshots/atlas-5.abk')).toBe(false);
    expect(r2Store.has('backups/snapshots/atlas-6.abk')).toBe(true);
    expect(r2Store.has('backups/restore-work/active.abk')).toBe(true);

    const snap = await runDailyBackup(env, { forceFull: true });
    expect(snap.ok).toBe(true);
    const latest = r2Store.get('backups/latest.abk')!.bytes;
    expect(new TextDecoder().decode(latest.slice(0, 4))).toBe('ABK2');
  });

  it('POST /api/cron/backup-execute answers immediately (202) and runs the backup in the Durable Object alarm', async () => {
    const { registerBackupRoutes } = await import('../routes/backups');
    const { RestoreHub } = await import('../durable/RestoreHub');
    const app = new Hono<{ Bindings: any }>();
    const agentPurge = vi.fn(async () => ({ deleted: 0 }));
    registerBackupRoutes(app, {
      requireOwner: () => ({ ok: true, username: 'owner' }),
      hmacSha256Hex: async () => 'hmac',
      writeAudit: async () => {},
      purgeAgentConversationsOlderThan: agentPurge,
    });
    const store = new Map<string, unknown>();
    let alarmAt: number | null = null;
    const state = {
      blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(),
      storage: {
        get: async (k: string) => store.get(k),
        put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)); },
        delete: async (k: string) => store.delete(k),
        setAlarm: async (t: number) => { alarmAt = t; },
        deleteAlarm: async () => { alarmAt = null; },
        transaction: async (fn: (txn: any) => Promise<unknown>) => fn({
          get: async (k: string) => store.get(k),
          put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)); },
          setAlarm: async (t: number) => { alarmAt = t; },
          deleteAlarm: async () => { alarmAt = null; },
        }),
      },
    };
    const uploads = new Map<string, Date>();
    let d1Queries = 0;
    const stmt = { all: async () => ({ results: [] }), first: async () => null, run: async () => ({ success: true }) };
    const env: any = {
      CRON_SECRET: 'cron-secret',
      BACKUP_ENCRYPTION_KEY: 'bkp-secret',
      IMAGES: {
        list: async () => ({ objects: [], truncated: false }),
        put: async (k: string) => { uploads.set(k, new Date()); },
        head: async (k: string) => (uploads.has(k) ? { key: k, uploaded: uploads.get(k) } : null),
        get: async () => null,
      },
      DB: { prepare: () => { d1Queries++; return { ...stmt, bind: () => stmt }; }, batch: async (stmts: any[]) => Promise.all(stmts.map(s => s.all())) },
    };
    const hub = new RestoreHub(state as any, env);
    env.RESTORE_HUB = {
      idFromName: (n: string) => n,
      get: () => ({ fetch: (u: string, init?: RequestInit) => hub.fetch(new Request(u, init)) }),
    };
    const headers = { Authorization: 'Bearer cron-secret' };

    const res = await app.request('/api/cron/backup-execute', { method: 'POST', headers }, env);
    expect(res.status).toBe(202);
    const j = (await res.json()) as any;
    expect(j).toMatchObject({ success: true, accepted: true, queued: true, skipped: false, status: 'queued' });
    expect(d1Queries).toBe(0); // no table was read while the HTTP caller received 202
    const pendingStatusResponse = await app.request(`/api/cron/backup-status?job_id=${encodeURIComponent(j.job_id)}`, { headers }, env);
    expect(pendingStatusResponse.headers.get('Cache-Control')).toContain('no-store');
    const pendingStatus = await pendingStatusResponse.json() as any;
    expect(pendingStatus.data).toMatchObject({ id: j.job_id, status: 'queued', result: { success: false, snapshot_written: null } });
    expect(pendingStatus.data.status).not.toBe('ok');
    expect(alarmAt).not.toBeNull();

    // A second call while queued does not start another run.
    const again = (await (await app.request('/api/cron/backup-execute', { method: 'POST', headers }, env)).json()) as any;
    expect(again.already_running).toBe(true);

    await hub.alarm();
    expect(d1Queries).toBeGreaterThan(0);
    const status = (await (await app.request(`/api/cron/backup-status?job_id=${encodeURIComponent(j.job_id)}`, { headers }, env)).json()) as any;
    expect(status.data).toMatchObject({ id: j.job_id, status: 'ok', attempts: 1, result: { success: true, snapshot_written: true } });
    expect(JSON.stringify(status.data)).not.toMatch(/backup_id|key|data:/);
    const mismatchedStatus = await app.request('/api/cron/backup-status?job_id=not-this-job', { headers }, env);
    expect(mismatchedStatus.status).toBe(503);
    expect(await mismatchedStatus.json()).toMatchObject({ success: false, code: 'BACKUP_STATUS_UNAVAILABLE' });
    const ownerStatus = await (await app.request('/api/admin/backup-status', {}, env)).json() as any;
    expect(ownerStatus.data.cron_job).toMatchObject({ status: 'ok', skipped: false, snapshot_written: true });
    store.set('cron_job', {
      id: 'old', status: 'failed', queued_at: new Date().toISOString(), error: 'private diagnostic data',
      failure_stage: 'private-stage', result: { backup_id: 'private-key', failure_code: 'private-code', failure_stage: 'private-stage', data: { key: 'private-key' } },
    });
    const failedStatus = await (await app.request('/api/admin/backup-status', {}, env)).json() as any;
    expect(failedStatus.data.cron_job).toMatchObject({ status: 'failed', failure_code: 'BACKUP_SCHEDULED_JOB_FAILED', failure_stage: null });
    expect(JSON.stringify(failedStatus)).not.toMatch(/private diagnostic data|private-stage|private-code|private-key/);
    const failedCronStatus = await (await app.request('/api/cron/backup-status', { headers }, env)).json() as any;
    expect(failedCronStatus.data).toMatchObject({ status: 'failed', failure_code: 'BACKUP_SCHEDULED_JOB_FAILED', result: { failure_code: 'BACKUP_SCHEDULED_JOB_FAILED', failure_stage: null } });
    expect(JSON.stringify(failedCronStatus)).not.toMatch(/private diagnostic data|private-stage|private-code|private-key/);

    // Legacy terminal jobs are sanitized too; the old backup_id is only used
    // to infer a boolean result and is never returned.
    store.set('cron_job', { id: 'legacy-ok', status: 'ok', queued_at: new Date().toISOString(), result: { success: true, skipped: false, backup_id: 'legacy-private-key' } });
    const legacyStatus = await (await app.request('/api/cron/backup-status', { headers }, env)).json() as any;
    expect(legacyStatus.data.result.snapshot_written).toBe(true);
    expect(JSON.stringify(legacyStatus)).not.toContain('legacy-private-key');

    // A failed or malformed Durable Object response is not an accepted job.
    env.RESTORE_HUB.get = () => ({ fetch: async () => new Response('{}', { status: 503 }) });
    const rejected = await app.request('/api/cron/backup-execute', { method: 'POST', headers }, env);
    expect(rejected.status).toBe(503);
    expect(await rejected.json()).toMatchObject({ success: false, code: 'BACKUP_QUEUE_UNAVAILABLE' });
    env.RESTORE_HUB.get = () => ({ fetch: async () => Response.json({ success: true }) });
    expect((await app.request('/api/cron/backup-execute', { method: 'POST', headers }, env)).status).toBe(503);
    const unavailableStatus = await app.request('/api/cron/backup-status', { headers }, env);
    expect(unavailableStatus.status).toBe(503);
    expect(await unavailableStatus.json()).toMatchObject({ success: false, code: 'BACKUP_STATUS_UNAVAILABLE' });
    env.RESTORE_HUB = undefined;
    expect((await app.request('/api/cron/backup-status', { headers }, env)).status).toBe(503);
    const unavailableAdminStatus = await (await app.request('/api/admin/backup-status', {}, env)).json() as any;
    expect(unavailableAdminStatus).toMatchObject({ success: true, data: { cron_status: 'unavailable' } });

    // Unauthorized callers get nothing.
    expect((await app.request('/api/cron/backup-status', {}, env)).status).toBe(401);
  });
});

it('does not start restore without a fresh readable and saved pre-restore backup', async () => {
  const { createPreRestoreBackup, runDailyBackup } = await import('../routes/backups');
  const r2 = new Map<string, Uint8Array>();
  let failCopy = false;
  const env = { BACKUP_ENCRYPTION_KEY: 'safety-test', DB: { prepare: () => ({ all: async () => ({ results: [] }), first: async () => null, bind() { return this; } }), batch: async (stmts: any[]) => Promise.all(stmts.map(s => s.all())) }, IMAGES: {
    get: async (k: string) => r2.has(k) ? { arrayBuffer: async () => r2.get(k)!.slice().buffer } : null,
    put: async (k: string, bytes: Uint8Array | ArrayBuffer) => { if (failCopy && k.startsWith('backups/pre-revert/')) throw new Error('unavailable'); r2.set(k, new Uint8Array(bytes)); },
    list: async () => ({ objects: [], truncated: false }),
  } };
  await expect(createPreRestoreBackup(env, 'owner', async () => ({ ok: false }))).rejects.toThrow('PRE_RESTORE_BACKUP_FAILED');
  await expect(createPreRestoreBackup(env, 'owner', async () => ({ ok: true, key: 'missing' }))).rejects.toThrow('PRE_RESTORE_BACKUP_FAILED');
  expect((await runDailyBackup(env, { forceFull: true })).ok).toBe(true);
  failCopy = true;
  await expect(createPreRestoreBackup(env, 'owner')).rejects.toThrow('PRE_RESTORE_BACKUP_FAILED');
  failCopy = false;
  const key = await createPreRestoreBackup(env, 'owner');
  expect(key.startsWith('backups/pre-revert/')).toBe(true);
  expect(r2.has(key)).toBe(true);
});

it('reads the selected latest snapshot before creating the pre-restore backup', async () => {
  const { registerBackupRoutes, runDailyBackup } = await import('../routes/backups');
  const app = new Hono<{ Bindings: any }>();
  registerBackupRoutes(app, { requireOwner: () => ({ ok: true, username: 'owner' }), hmacSha256Hex: async () => '', writeAudit: async () => {}, purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }) });
  const r2 = new Map<string, Uint8Array>();
  let value = 'old';
  const env: any = { BACKUP_ENCRYPTION_KEY: 'restore-latest-test', DB: { prepare: (sql: string) => ({ bind() { return this; }, first: async () => null, all: async () => ({ results: sql.includes('sqlite_master') ? [{ name: 'products', sql: 'CREATE TABLE products(id INTEGER, name TEXT)' }] : sql.includes('pragma_table_xinfo') ? [{ name: 'id', hidden: 0 }, { name: 'name', hidden: 0 }] : sql.includes(' AS typed FROM') ? [{ typed: JSON.stringify([['integer', '1'], ['text', Buffer.from(value).toString('hex').toUpperCase()]]) }] : sql.includes('FROM products') ? [{ id: 1, name: value }] : [] }) }), batch: async (stmts: any[]) => Promise.all(stmts.map(s => s.all())) }, IMAGES: {
    get: async (k: string) => r2.has(k) ? { arrayBuffer: async () => r2.get(k)!.slice().buffer } : null,
    put: async (k: string, data: string | ArrayBuffer | Uint8Array) => { r2.set(k, typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)); },
    list: async () => ({ objects: [], truncated: false }),
  }, RESTORE_HUB: { idFromName: () => 'id', get: () => ({ fetch: async () => Response.json({ success: true }) }) } };
  expect((await runDailyBackup(env, { forceFull: true })).ok).toBe(true);
  value = 'current';
  const response = await app.request('/api/admin/backups/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'backups/latest.abk' }) }, env);
  expect(response.status).toBe(200);
  const workKey = [...r2.keys()].find(k => k.startsWith('backups/restore-work/'))!;
  expect(workKey).toMatch(/^backups\/restore-work\/.+\.abk$/);
  const { decryptRestoreWork } = await import('../routes/backups');
  const jobId = workKey.slice('backups/restore-work/'.length, -'.abk'.length);
  const work = await decryptRestoreWork(env, jobId, r2.get(workKey)!.slice().buffer);
  expect(work.products).toEqual([{ id: 1, name: 'old' }]);

  // A lost reservation response is reconciled by its own job ID, not
  // mistaken for a conflicting reservation or launched a second time.
  let reservation: any = null; let loseReservation = true; let starts = 0;
  env.RESTORE_HUB.get = () => ({ fetch: async (url: string, init?: RequestInit) => {
    if (url.endsWith('/job') || url.endsWith('/reserve')) {
      reservation = { ...reservation, ...JSON.parse(String(init?.body)) };
      if (loseReservation) { loseReservation = false; throw new Error('lost reservation response'); }
      return Response.json({ success: true });
    }
    if (url.endsWith('/start')) { starts++; return Response.json({ success: true }); }
    return Response.json({ success: true, data: reservation });
  } });
  const recovered = await app.request('/api/admin/backups/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'backups/latest.abk' }) }, env);
  expect(recovered.status).toBe(200);
  expect(reservation.id).toBe((await recovered.json() as any).data.job_id);
  expect(starts).toBe(1);

  // A lost start response might mean the DO started: do not execute a second
  // restore in the Worker. Record an explicitly indeterminate result instead.
  const cache = new Map<string, string>();
  env.CACHE = { put: async (k: string, v: string) => { cache.set(k, v); }, get: async (k: string) => cache.get(k) || null };
  env.RESTORE_HUB.get = () => ({ fetch: async (url: string) => { if (url.endsWith('/start')) throw new Error('connection lost'); return Response.json({ success: true }); } });
  const again = await app.request('/api/admin/backups/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'backups/latest.abk' }) }, env);
  const id = (await again.json() as any).data.job_id;
  expect(JSON.parse(cache.get(`restore_job:${id}`)!)).toMatchObject({ status: 'running' });
  expect(cache.get(`restore_handoff_uncertain:${id}`)).toBe('1');
  const status = await app.request(`/api/admin/backups/restore-status?id=${id}`, {}, env);
  expect((await status.json() as any).data).toMatchObject({ status: 'running', handoff_uncertain: true });

  // The accepted job remains authoritative even when the /start response is lost.
  let job: any = null; let startAttempts = 0;
  env.RESTORE_HUB.get = () => ({ fetch: async (url: string, init?: RequestInit) => {
    if (url.endsWith('/job')) { job = JSON.parse(String(init?.body)); return Response.json({ success: true }); }
    if (url.endsWith('/start')) {
      if (++startAttempts === 1) { job = { ...JSON.parse(String(init?.body)), table_index: 1, status: 'running' }; throw new Error('response lost after acceptance'); }
      return Response.json({ success: true, data: job });
    }
    return Response.json({ success: true, data: job });
  } });
  const accepted = await app.request('/api/admin/backups/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'backups/latest.abk' }) }, env);
  const acceptedId = (await accepted.json() as any).data.job_id;
  expect(job).toMatchObject({ id: acceptedId, status: 'running', start: true, table_index: 1 });
  expect(startAttempts).toBe(2);
  expect(cache.has(`restore_handoff_uncertain:${acceptedId}`)).toBe(false);

});

it('refuses unsafe fallback without touching data and still accepts empty replacement via RestoreHub', async () => {
  const { registerBackupRoutes } = await import('../routes/backups');
  const app = new Hono<{ Bindings: any }>();
  registerBackupRoutes(app, { requireOwner: () => ({ ok: true, username: 'owner' }), hmacSha256Hex: async () => '', writeAudit: async () => {}, purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }) });
  const r2 = new Map<string, Uint8Array>(), cache = new Map<string, string>();
  const env: any = { BACKUP_ENCRYPTION_KEY: 'empty-restore-test', DB: { prepare: () => ({ bind() { return this; }, first: async () => null, all: async () => ({ results: [] }) }), batch: async (stmts: any[]) => Promise.all(stmts.map(s => s.all())) }, CACHE: { put: async (k: string, v: string) => { cache.set(k, v); }, get: async (k: string) => cache.get(k) || null }, IMAGES: {
    get: async (k: string) => r2.has(k) ? { arrayBuffer: async () => r2.get(k)!.slice().buffer } : null,
    put: async (k: string, data: string | ArrayBuffer | Uint8Array) => { r2.set(k, typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)); },
    list: async () => ({ objects: [], truncated: false }),
  } };
  const request = () => app.request('/api/admin/backups/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload: { app: 'atlas-commerce', tables: { products: [] } } }) }, env);
  const fallback = await request();
  expect(fallback.status).toBe(503);
  expect(await fallback.json()).toMatchObject({ success: false, code: 'RESTORE_HUB_REQUIRED' });
  expect(cache.size).toBe(0);
  expect(r2.size).toBe(0);
  const nonempty = await app.request('/api/admin/backups/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload: { app: 'atlas-commerce', tables: { products: [{ id: 1 }] } } }) }, env);
  expect(nonempty.status).toBe(503);
  expect(cache.size).toBe(0);
  expect(r2.size).toBe(0);
  let started = false;
  env.RESTORE_HUB = { idFromName: () => 'id', get: () => ({ fetch: async (url: string) => { if (url.endsWith('/start')) started = true; return Response.json({ success: true }); } }) };
  await request(); expect(started).toBe(true);
});
