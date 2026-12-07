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
