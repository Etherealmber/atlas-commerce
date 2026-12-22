import { expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { restoreAtomicReplacement } from '../lib/restoreAtomicReplacement';

it('compares the pre-restore rows inside the replacement transaction', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE);\nINSERT INTO clients VALUES (1, "current");');
    const ddl = (await db.prepare("SELECT sql FROM sqlite_master WHERE name = 'clients'").first() as any).sql;
    const expected = { tables: { clients: [{ id: 1, name: 'current' }] }, schema: { clients: ddl } };
    const replacement = { clients: [{ id: 1, name: 'backup' }] };
    await db.prepare('UPDATE clients SET name = ? WHERE id = 1').bind('CURRENT').run();
    await expect(restoreAtomicReplacement(db as unknown as D1Database, 'race', ['clients'], replacement, new Set(['clients']), expected)).rejects.toThrow('RESTORE_BATCH_FAILED');
    expect(await db.prepare('SELECT name FROM clients').first()).toEqual({ name: 'CURRENT' });
    await db.prepare('UPDATE clients SET name = ? WHERE id = 1').bind('current').run();
    expect(await restoreAtomicReplacement(db as unknown as D1Database, 'safe', ['clients'], replacement, new Set(['clients']), expected)).toMatchObject({ alreadyApplied: false });
    expect(await db.prepare('SELECT name FROM clients').first()).toEqual({ name: 'backup' });
    await db.prepare('UPDATE clients SET name = ? WHERE id = 1').bind('later').run();
    expect(await restoreAtomicReplacement(db as unknown as D1Database, 'safe', ['clients'], replacement, new Set(['clients']), expected)).toMatchObject({ alreadyApplied: true });
    expect(await db.prepare('SELECT name FROM clients').first()).toEqual({ name: 'later' });
  } finally { await mf.dispose(); }
}, 30000);

it('detects inserted, deleted, duplicate and null changes and rejects missing snapshot tables', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE clients(name TEXT);\nINSERT INTO clients VALUES (NULL), (NULL), ("one");');
    const replacement = { clients: [{ name: 'backup' }] };
    const ddl = (await db.prepare("SELECT sql FROM sqlite_master WHERE name = 'clients'").first() as any).sql;
    for (const [id, rows] of [
      ['insert', [{ name: null }, { name: null }]],
      ['delete', [{ name: null }, { name: null }, { name: 'one' }, { name: 'old' }]],
      ['duplicate', [{ name: null }, { name: 'one' }, { name: 'one' }]],
    ] as const) {
      await expect(restoreAtomicReplacement(db as unknown as D1Database, id, ['clients'], replacement, new Set(['clients']), { tables: { clients: rows }, schema: { clients: ddl } })).rejects.toThrow('RESTORE_BATCH_FAILED');
      expect((await db.prepare('SELECT name FROM clients').all()).results).toHaveLength(3);
    }
    await expect(restoreAtomicReplacement(db as unknown as D1Database, 'schema-change', ['clients'], replacement, new Set(['clients']), { tables: { clients: [{ name: null }, { name: null }, { name: 'one' }] }, schema: { clients: 'CREATE TABLE clients(name TEXT, extra TEXT)' } })).rejects.toThrow('RESTORE_BATCH_FAILED');
    await expect(restoreAtomicReplacement(db as unknown as D1Database, 'missing', ['clients'], replacement, new Set(['clients']), { tables: {}, schema: {} })).rejects.toThrow('RESTORE_SAFETY_SNAPSHOT_INVALID');
    await expect(restoreAtomicReplacement(db as unknown as D1Database, 'too-many', ['clients'], replacement, new Set(['clients']), { tables: { clients: Array.from({ length: 5001 }, () => ({ name: 'a' })) }, schema: { clients: ddl } })).rejects.toThrow('RESTORE_SAFETY_SNAPSHOT_INVALID');
    await expect(restoreAtomicReplacement(db as unknown as D1Database, 'too-large', ['clients'], replacement, new Set(['clients']), { tables: { clients: [{ name: 'x'.repeat(8 * 1024 * 1024) }] }, schema: { clients: ddl } })).rejects.toThrow('RESTORE_SAFETY_SNAPSHOT_INVALID');
  } finally { await mf.dispose(); }
}, 30000);

it('preserves a concurrent selected-table edit regardless of transaction ordering', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT);\nINSERT INTO clients VALUES (1, "current");');
    const ddl = (await db.prepare("SELECT sql FROM sqlite_master WHERE name = 'clients'").first() as any).sql;
    for (let i = 0; i < 12; i++) {
      await db.prepare('UPDATE clients SET name = ? WHERE id = 1').bind('current').run();
      const restore = restoreAtomicReplacement(db as unknown as D1Database, `race-${i}`, ['clients'], { clients: [{ id: 1, name: 'backup' }] }, new Set(['clients']), { tables: { clients: [{ id: 1, name: 'current' }] }, schema: { clients: ddl } });
      const write = db.batch([db.prepare('UPDATE clients SET name = ? WHERE id = 1').bind('newer')]);
      const [outcome, writer] = await Promise.allSettled([restore, write]);
      expect(writer.status).toBe('fulfilled');
      if (outcome.status === 'rejected') expect(String(outcome.reason)).toContain('RESTORE_BATCH_FAILED');
      expect(await db.prepare('SELECT name FROM clients WHERE id = 1').first()).toEqual({ name: 'newer' });
    }
  } finally { await mf.dispose(); }
}, 30000);

it('uses authenticated typed safety evidence to reject integer precision and storage-type changes', async () => {
  const { createPreRestoreBackup, decryptBackupBytes } = await import('../routes/backups');
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY, value);\nINSERT INTO clients VALUES (1, 9007199254740993), (2, 1.0);');
    const store = new Map<string, Uint8Array>();
    const env = { DB: db, BACKUP_ENCRYPTION_KEY: 'typed-guard-test', IMAGES: {
      put: async (key: string, bytes: Uint8Array) => { store.set(key, new Uint8Array(bytes)); },
      get: async (key: string) => store.has(key) ? { arrayBuffer: async () => store.get(key)!.slice().buffer } : null,
      list: async () => ({ objects: [], truncated: false }),
    } };
    const key = await createPreRestoreBackup(env, 'owner');
    const safety = await decryptBackupBytes(env, store.get(key)!);
    const expected = { typed: safety.d1_typed, schema: safety.d1_schema };
    const replacement = { clients: [{ id: 1, value: 'backup' }] };
    const apply = (id: string) => restoreAtomicReplacement(db as unknown as D1Database, id, ['clients'], replacement, new Set(['clients']), expected);
    await db.prepare('UPDATE clients SET value=9007199254740992 WHERE id=1').run();
    await expect(apply('integer-change')).rejects.toThrow('RESTORE_BATCH_FAILED');
    expect(await db.prepare('SELECT CAST(value AS TEXT) AS value FROM clients WHERE id=1').first()).toEqual({ value: '9007199254740992' });
    await db.prepare('UPDATE clients SET value=9007199254740993 WHERE id=1').run();
    await db.prepare('UPDATE clients SET value=1 WHERE id=2').run();
    await expect(apply('type-change')).rejects.toThrow('RESTORE_BATCH_FAILED');
    expect(await db.prepare('SELECT typeof(value) AS kind FROM clients WHERE id=2').first()).toEqual({ kind: 'integer' });
    await db.prepare('UPDATE clients SET value=1.0 WHERE id=2').run();
    for (let i = 0; i < 8; i++) {
      await db.prepare('UPDATE clients SET value=9007199254740993 WHERE id=1').run();
      await db.prepare('INSERT OR IGNORE INTO clients VALUES (2, 1.0)').run();
      const [restore, writer] = await Promise.allSettled([
        apply(`typed-race-${i}`),
        db.batch([db.prepare('UPDATE clients SET value=9007199254740992 WHERE id=1')]),
      ]);
      expect(writer.status).toBe('fulfilled');
      if (restore.status === 'rejected') expect(String(restore.reason)).toContain('RESTORE_BATCH_FAILED');
      expect(await db.prepare('SELECT CAST(value AS TEXT) AS value FROM clients WHERE id=1').first()).toEqual({ value: '9007199254740992' });
    }
    await db.prepare('UPDATE clients SET value=9007199254740993 WHERE id=1').run();
    await db.prepare('INSERT OR IGNORE INTO clients VALUES (2, 1.0)').run();
    expect(await apply('same-snapshot')).toMatchObject({ alreadyApplied: false });
    expect((await db.prepare('SELECT * FROM clients').all()).results).toEqual([{ id: 1, value: 'backup' }]);
  } finally { await mf.dispose(); }
}, 30000);

it('compares typed byte values and duplicate counts, and fails closed on invalid evidence', async () => {
  const { typedRestoreRowExpression } = await import('../lib/typedRestoreSnapshot');
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec(`CREATE TABLE clients(value);\nINSERT INTO clients VALUES (NULL), (NULL), (x'00ff'), ('a' || char(0) || 'b'), (1.0000000000000002);`);
    const schema = (await db.prepare("SELECT sql FROM sqlite_master WHERE name='clients'").first() as any).sql;
    const result = await db.prepare(`SELECT ${typedRestoreRowExpression(['value'])} AS typed FROM clients`).all();
    const rows = result.results.map((r: any) => JSON.parse(r.typed));
    const expected = { typed: { clients: { columns: ['value'], rows } }, schema: { clients: schema } };
    const replacement = { clients: [{ value: 'backup' }] };
    const apply = (id: string, evidence: any = expected) => restoreAtomicReplacement(db as unknown as D1Database, id, ['clients'], replacement, new Set(['clients']), evidence);
    for (const [id, sql] of [
      ['duplicates', 'DELETE FROM clients WHERE rowid=1'],
      ['blob', "UPDATE clients SET value=x'00fe' WHERE typeof(value)='blob'"],
      ['text', "UPDATE clients SET value='a' || char(0) || 'c' WHERE typeof(value)='text'"],
      ['real', "UPDATE clients SET value=1.0000000000000004 WHERE typeof(value)='real'"],
    ]) {
      await db.prepare(sql).run();
      await expect(apply(id)).rejects.toThrow('RESTORE_BATCH_FAILED');
      await db.exec(`DELETE FROM clients;\nINSERT INTO clients VALUES (NULL), (NULL), (x'00ff'), ('a' || char(0) || 'b'), (1.0000000000000002);`);
    }
    await expect(apply('missing', { typed: {}, schema: {} })).rejects.toThrow('RESTORE_SAFETY_SNAPSHOT_INVALID');
    await expect(apply('malformed', { typed: { clients: { columns: ['value'], rows: [[['blob', 'ZZ']]] } }, schema: { clients: schema } })).rejects.toThrow('RESTORE_SAFETY_SNAPSHOT_INVALID');
    await expect(apply('columns', { typed: { clients: { columns: ['other'], rows } }, schema: { clients: schema } })).rejects.toThrow('RESTORE_SAFETY_SNAPSHOT_INVALID');
    await expect(apply('schema', { ...expected, schema: { clients: 'CREATE TABLE clients(value, extra)' } })).rejects.toThrow('RESTORE_BATCH_FAILED');
    await expect(apply('too-many', { typed: { clients: { columns: ['value'], rows: Array.from({ length: 5001 }, () => [['null', null]]) } }, schema: { clients: schema } })).rejects.toThrow('RESTORE_SAFETY_SNAPSHOT_INVALID');
    await expect(apply('too-large', { typed: { clients: { columns: ['value'], rows: [[['text', '41'.repeat(4 * 1024 * 1024)]]] } }, schema: { clients: schema } })).rejects.toThrow('RESTORE_SAFETY_SNAPSHOT_INVALID');
    expect((await db.prepare('SELECT count(*) AS n FROM clients').first() as any).n).toBe(5);
    expect(await apply('unchanged')).toMatchObject({ alreadyApplied: false });
  } finally { await mf.dispose(); }
}, 30000);

it('commits a non-empty typed no-op without replacing rows and persists its outcome', async () => {
  const { typedRestoreRowExpression } = await import('../lib/typedRestoreSnapshot');
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'], compatibilityDate: '2026-01-01' }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec("CREATE TABLE clients(name TEXT, value INTEGER);\nINSERT INTO clients(rowid,name,value) VALUES (42,'café',7),(43,'café',7);");
    const schema = (await db.prepare("SELECT sql FROM sqlite_master WHERE name='clients'").first() as any).sql;
    const typed = await db.prepare(`SELECT ${typedRestoreRowExpression(['name', 'value'])} AS typed FROM clients`).all();
    const expected = { typed: { clients: { columns: ['name', 'value'], rows: typed.results.map((r: any) => JSON.parse(r.typed)) } }, schema: { clients: schema } };
    const payload = { clients: [{ name: 'café', value: 7 }, { name: 'café', value: 7 }] };
    const apply = (id: string, data: any = payload) => restoreAtomicReplacement(db as unknown as D1Database, id, ['clients'], data, new Set(['clients']), expected);
    await apply('noop');
    expect((await db.prepare('SELECT rowid FROM clients ORDER BY rowid').all()).results).toEqual([{ rowid: 42 }, { rowid: 43 }]);
    expect(await db.prepare('SELECT job_id FROM restore_atomic_noops WHERE job_id=?').bind('noop').first()).toEqual({ job_id: 'noop' });
    expect(await apply('noop')).toMatchObject({ alreadyApplied: true });
    await expect(apply('noop', { clients: [] })).rejects.toThrow('RESTORE_JOB_CONFLICT');
    await db.prepare("UPDATE clients SET name='changed' WHERE rowid=42").run();
    await expect(apply('stale')).rejects.toThrow('RESTORE_BATCH_FAILED');
    expect(await db.prepare('SELECT job_id FROM restore_atomic_noops WHERE job_id=?').bind('stale').first()).toBeNull();
    await db.prepare("UPDATE clients SET name='café' WHERE rowid=42").run();
    await apply('different', { clients: [{ name: 'other', value: 7 }] });
    expect(await db.prepare('SELECT job_id FROM restore_atomic_noops WHERE job_id=?').bind('different').first()).toBeNull();
    expect((await db.prepare('SELECT name FROM clients').all()).results).toEqual([{ name: 'other' }]);
  } finally { await mf.dispose(); }
}, 30000);
