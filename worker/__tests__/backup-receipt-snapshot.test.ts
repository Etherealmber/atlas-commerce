import { expect, it, vi } from 'vitest';

// These fake-D1 fixtures test receipt capture; the workerd gate suite tests arbitration.
vi.mock('../lib/backupPublicationGate', () => ({
  ensureBackupPublicationGate: async () => {}, acquireBackupPublicationGate: async () => {}, releaseBackupPublicationGate: async () => {},
}));
import { decryptBackupBytes, runDailyBackup } from '../routes/backups';

it('captures receipt-related tables in one batch and fails rather than publishing an incomplete batch', async () => {
  const names = ['bills', 'bill_items', 'bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals', 'products', 'stock_locations', 'stock_location_qty', 'stock_location_revisions', 'stock_movements'];
  const store = new Map<string, Uint8Array>();
  let broken = false;
  let batches = 0;
  let version = 0;
  const db = {
    prepare(sql: string) { return { sql, bind() { return this; }, async first() { return null; }, async all() {
      if (sql.includes('sqlite_master')) return { results: names.map(name => ({ name })) };
      return { results: [] };
    } }; },
    async batch(stmts: { sql: string }[]) {
      batches++;
      const snapshotVersion = version;
      const result = stmts.map(stmt => ({ success: true, results: [{ id: snapshotVersion, table: /FROM (\w+)/.exec(stmt.sql)?.[1] }] }));
      version++;
      return broken ? result.slice(1) : result;
    },
  };
  const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'test-key', IMAGES: {
    async get(key: string) { const data = store.get(key); return data ? { arrayBuffer: async () => data.slice().buffer } : null; },
    async put(key: string, value: Uint8Array) { store.set(key, new Uint8Array(value)); },
    async head(key: string) { return store.has(key) ? {} : null; },
    async list() { return { objects: [], truncated: false }; },
  } };
  expect((await runDailyBackup(env, { forceFull: true })).ok).toBe(true);
  expect(batches).toBe(1);
  const first = store.get('backups/latest.abk')!;
  const data = await decryptBackupBytes(env, first);
  for (const name of names) expect(data.tables[name]).toEqual([{ id: 0, table: name }]);
  broken = true;
  expect((await runDailyBackup(env, { forceFull: true })).ok).toBe(false);
  expect(store.get('backups/latest.abk')).toBe(first);
});

it('permits an empty lazily-created receipt schema without inventory tables but rejects incomplete nonempty history', async () => {
  const store = new Map<string, Uint8Array>(); let active = false;
  const names = ['bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals'];
  const db = {
    prepare(sql: string) { return { sql, bind() { return this; }, async first() { return null; }, async all() { return { results: sql.includes('sqlite_master') ? names.map(name => ({ name })) : [] }; } }; },
    async batch(stmts: { sql: string }[]) { return stmts.map(s => ({ success: true, results: active && s.sql.includes('bill_receipt_operations') ? [{ operation_id: 'x' }] : [] })); },
  };
  const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'test-key', IMAGES: {
    async get(key: string) { const data = store.get(key); return data ? { arrayBuffer: async () => data.slice().buffer } : null; },
    async put(key: string, value: Uint8Array) { store.set(key, new Uint8Array(value)); },
    async list() { return { objects: [], truncated: false }; },
  } };
  expect((await runDailyBackup(env, { forceFull: true })).ok).toBe(true);
  const prior = store.get('backups/latest.abk'); active = true;
  expect((await runDailyBackup(env, { forceFull: true })).ok).toBe(false);
  expect(store.get('backups/latest.abk')).toBe(prior);
});

it('does not publish a snapshot when the receipt schema appears during unbatched reads', async () => {
  const store = new Map<string, Uint8Array>();
  const db = { prepare(sql: string) { return { bind() { return this; }, async first() { return null; }, async all() {
    if (sql.includes("name = 'bill_receipt_operations'")) return { results: [{ name: 'bill_receipt_operations' }] };
    if (sql.includes('sqlite_master')) return { results: [{ name: 'bills' }, { name: 'bill_items' }] };
    return { results: [] };
  } }; } };
  const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'test-key', IMAGES: {
    async put(key: string, value: Uint8Array) { store.set(key, new Uint8Array(value)); },
    async list() { return { objects: [], truncated: false }; },
  } };
  const result = await runDailyBackup(env, { forceFull: true });
  expect(result.ok).toBe(false);
  expect(result.error).toBe('Receipt schema changed during backup');
  expect(store.has('backups/latest.abk')).toBe(false);
});

it.each(['unreadable', 'oversized'] as const)('does not replace latest with a %s existing table', async fault => {
  const store = new Map<string, Uint8Array>(); const old = new Uint8Array([1, 2, 3]); store.set('backups/latest.abk', old);
  const db = { prepare(sql: string) { return { bind() { return this; }, async first() { return null; }, async all() {
    if (sql.includes('sqlite_master')) return { results: [{ name: 'clients' }] };
    if (sql.includes('FROM clients')) {
      if (fault === 'unreadable') throw new Error('read unavailable');
      return { results: Array.from({ length: 200001 }, () => ({ id: 1 })) };
    }
    return { results: [] };
  } }; } };
  const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'test-key', IMAGES: {
    async put(key: string, value: Uint8Array) { store.set(key, new Uint8Array(value)); },
    async list() { return { objects: [], truncated: false }; },
  } };
  expect((await runDailyBackup(env, { forceFull: true })).ok).toBe(false);
  expect(store.get('backups/latest.abk')).toBe(old);
});
