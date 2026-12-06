import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { findOrphanInvoiceLedgerRows } from '../lib/ledgerReconcile';

describe('ledger reconciliation invoice lookup', () => {
  it('retains order, duplicates and leading-zero matching while batching lookup queries', async () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      sqlite.exec('CREATE TABLE invoices (id INTEGER PRIMARY KEY)');
      const insert = sqlite.prepare('INSERT INTO invoices VALUES (?)');
      for (let i = 1; i <= 100; i++) insert.run(i);
      let queries = 0;
      const db = { prepare(sql: string) { return { bind(...args: string[]) { return { async all() { queries++; return { results: sqlite.prepare(sql).all(...args) }; } }; } }; } } as any;
      const rows = Array.from({ length: 200 }, (_, i) => ({ notes: `invoice_id:${String(i + 1).padStart(4, '0')}`, id: i }));
      rows.push({ notes: 'invoice_id:0101 extra', id: 200 }, { notes: 'no invoice', id: 201 });
      const result = await findOrphanInvoiceLedgerRows(db, rows);
      expect(result.map(row => row.id)).toEqual([...Array.from({ length: 100 }, (_, i) => i + 100), 200]);
      expect(queries).toBe(3); // 200 unique references rather than 201 lookups
      queries = 0;
      expect(await findOrphanInvoiceLedgerRows(db, [{ notes: 'not a reference' }])).toEqual([]);
      expect(queries).toBe(0);
    } finally { sqlite.close(); }
  });
});
