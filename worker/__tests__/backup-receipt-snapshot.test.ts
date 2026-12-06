import { expect, it } from 'vitest';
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
