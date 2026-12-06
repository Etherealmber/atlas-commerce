type LedgerRow = { notes?: unknown };
type InvoiceLookupDb = Pick<D1Database, 'prepare'>;

/** Fetch referenced invoice IDs in bounded batches instead of one query per ledger row. */
export async function findOrphanInvoiceLedgerRows<T extends LedgerRow>(db: InvoiceLookupDb, ledger: T[]): Promise<T[]> {
  const references = ledger.map(row => /invoice_id:(\d+)/.exec(String(row.notes || ''))?.[1] ?? null);
  const normalize = (id: string) => id.replace(/^0+(?=\d)/, '');
  const unique = [...new Set(references.filter((id): id is string => id !== null).map(normalize))];
  const existing = new Set<string>();
  // Stay within SQLite/D1's parameter limits, including on older deployments.
  for (let start = 0; start < unique.length; start += 80) {
    const batch = unique.slice(start, start + 80);
    const result = await db.prepare(`SELECT id FROM invoices WHERE id IN (${batch.map(() => '?').join(',')})`).bind(...batch).all<{ id: number | string }>();
    for (const row of result.results || []) existing.add(String(row.id));
  }
  return ledger.filter((_row, index) => references[index] !== null && !existing.has(normalize(references[index]!)));
}
