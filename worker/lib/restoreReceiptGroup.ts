/**
 * Receipt history is meaningful only alongside the stock and bill state from
 * the same snapshot. The fallback is a merge, so never OR IGNORE its rows.
 * Restore this bounded group into an empty destination in one D1 transaction;
 * reject ambiguous merges and inconsistent/incomplete snapshots instead.
 */
export const RECEIPT_RESTORE_GROUP = [
  'stock_locations', 'products', 'bills', 'bill_items', 'bill_payments',
  'stock_location_qty', 'stock_location_revisions', 'stock_movements',
  'bill_receipt_operations', 'bill_receipt_reversals', 'bill_receipt_lines',
] as const;
export const RECEIPT_HISTORY_TABLES = ['bill_receipt_operations', 'bill_receipt_reversals', 'bill_receipt_lines'] as const;
const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export async function restoreReceiptGroupIfNeeded(db: D1Database, tables: Record<string, unknown>): Promise<{ tables: string[]; rows: number } | null> {
  if (!RECEIPT_HISTORY_TABLES.some(name => Array.isArray(tables[name]) && (tables[name] as unknown[]).length > 0)) return null;
  if (RECEIPT_RESTORE_GROUP.some(name => !Array.isArray(tables[name]))) throw new Error('RESTORE_RECEIPT_GROUP_INCOMPLETE');
  const total = RECEIPT_RESTORE_GROUP.reduce((n, name) => n + (tables[name] as unknown[]).length, 0);
  // Fail closed instead of risking an oversized transaction or silent chunking.
  const vendorRows = Array.isArray(tables.vendors) ? tables.vendors.length : 0;
  if (total + vendorRows > 5000) throw new Error('RESTORE_RECEIPT_GROUP_TOO_LARGE');
  const statements: D1PreparedStatement[] = [];
  const marker = crypto.randomUUID();
  statements.push(db.prepare(`INSERT INTO bill_receipt_assertions(marker, ok) SELECT ?, CASE WHEN ${RECEIPT_RESTORE_GROUP.map(t => `NOT EXISTS (SELECT 1 FROM ${t})`).join(' AND ')} THEN 1 ELSE 0 END`).bind(marker));
  // The legacy merge helper inserts receipt bills before the outer restore
  // reaches vendors. Import vendors in this same transaction so bill foreign
  // keys cannot fail after part of the receipt group has committed.
  const importVendors = Array.isArray(tables.vendors) && (tables.vendors as unknown[]).length > 0;
  const importOrder: readonly string[] = importVendors ? ['vendors', ...RECEIPT_RESTORE_GROUP] : RECEIPT_RESTORE_GROUP;
  for (const name of importOrder) {
    const rows = tables[name] as unknown[];
    if (!rows.length) continue;
    const info = await db.prepare(`PRAGMA table_info(${name})`).all();
    const columns = new Set((info.results || []).map((col: any) => String(col.name)));
    if (!columns.size) throw new Error('RESTORE_RECEIPT_SCHEMA_MISSING');
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('RESTORE_RECEIPT_INVALID_ROW');
      const keys = Object.keys(row);
      if (!keys.length || keys.length > 100 || keys.some(k => !IDENT.test(k) || !columns.has(k))) throw new Error('RESTORE_RECEIPT_INVALID_ROW');
      const values = keys.map(k => (row as Record<string, unknown>)[k]);
      if (values.some(v => v !== null && (typeof v !== 'string' && (typeof v !== 'number' || !Number.isFinite(v))))) throw new Error('RESTORE_RECEIPT_INVALID_ROW');
      statements.push(db.prepare(`${name === 'vendors' ? 'INSERT OR IGNORE' : 'INSERT'} INTO ${name} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).bind(...values));
    }
  }
  const billInfo = await db.prepare('PRAGMA table_info(bills)').all();
  if ((billInfo.results || []).some((col: any) => col.name === 'vendor_id')) {
    statements.push(db.prepare(`INSERT INTO bill_receipt_assertions(marker, ok) SELECT ?, CASE WHEN NOT EXISTS (
      SELECT 1 FROM bills b WHERE b.vendor_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM vendors v WHERE v.id=b.vendor_id)
    ) THEN 1 ELSE 0 END`).bind(`${marker}:vendors`));
  }
  statements.push(receiptConsistencyAssertion(db, `${marker}:validated`));
  statements.push(db.prepare(`DELETE FROM bill_receipt_assertions WHERE marker IN (?, ?, ?)`).bind(marker, `${marker}:validated`, `${marker}:vendors`));
  await db.batch(statements);
  return { tables: importVendors ? [...RECEIPT_RESTORE_GROUP, 'vendors'] : [...RECEIPT_RESTORE_GROUP], rows: total + (importVendors ? (tables.vendors as unknown[]).length : 0) };
}

export function receiptConsistencyAssertion(db: D1Database, marker: string): D1PreparedStatement {
  // Validate after insertion but inside the same transaction, so failure rolls
  // back every group row. Stock may legitimately have been sold since receipt,
  // so compare global stock with locations, not current stock with receipts.
  return db.prepare(`INSERT INTO bill_receipt_assertions(marker, ok) SELECT ?, CASE WHEN
    NOT EXISTS (SELECT 1 FROM bill_receipt_operations o WHERE NOT EXISTS (SELECT 1 FROM bill_receipt_lines l WHERE l.operation_id = o.operation_id AND l.bill_id = o.bill_id))
    AND NOT EXISTS (SELECT 1 FROM bill_receipt_lines l LEFT JOIN bill_receipt_operations o ON o.operation_id = l.operation_id AND o.bill_id = l.bill_id
      LEFT JOIN bill_items i ON i.id = l.bill_item_id AND i.bill_id = l.bill_id
      LEFT JOIN bills b ON b.id = l.bill_id
      LEFT JOIN bill_receipt_reversals r ON r.id = l.reversal_id AND r.bill_id = l.bill_id
      WHERE o.operation_id IS NULL OR typeof(l.quantity) NOT IN ('integer','real') OR l.quantity <= 0 OR l.stock_applied NOT IN (0,1)
        OR (l.opening_received IS NOT NULL AND typeof(l.opening_received) NOT IN ('integer','real'))
        OR (l.reversed_at IS NOT NULL AND r.id IS NULL)
        OR (l.reversed_at IS NULL AND (i.id IS NULL OR b.id IS NULL OR i.product_id IS NOT l.product_id
          OR l.opening_received < 0 OR typeof(COALESCE(i.qty_received,0)) NOT IN ('integer','real') OR ABS(COALESCE(i.qty_received,0) - COALESCE(l.opening_received,0) -
            (SELECT COALESCE(SUM(a.quantity),0) FROM bill_receipt_lines a WHERE a.bill_id=l.bill_id AND a.bill_item_id=l.bill_item_id AND a.reversed_at IS NULL)) > 0.000000001)))
    AND NOT EXISTS (SELECT 1 FROM bill_receipt_lines l LEFT JOIN products p ON p.id=l.product_id
      LEFT JOIN stock_locations s ON s.id=l.location_id
      WHERE l.reversed_at IS NULL AND l.stock_applied=1 AND (p.id IS NULL OR s.id IS NULL))
    AND NOT EXISTS (SELECT 1 FROM bill_receipt_lines l JOIN bills b ON b.id=l.bill_id
      WHERE l.reversed_at IS NULL AND l.stock_applied=1
      GROUP BY l.bill_id, l.product_id, l.location_id
      HAVING NOT EXISTS (SELECT 1 FROM stock_location_revisions v WHERE v.product_id=l.product_id AND v.location_id=l.location_id)
        OR COALESCE((SELECT SUM(m.quantity) FROM stock_movements m WHERE m.type='purchase' AND m.reference=b.number
          AND m.product_id=l.product_id AND m.location_id=l.location_id),0) + 0.000000001 < SUM(l.quantity))
    AND NOT EXISTS (SELECT 1 FROM products p WHERE EXISTS (SELECT 1 FROM bill_receipt_lines l WHERE l.product_id=p.id AND l.reversed_at IS NULL AND l.stock_applied=1)
      AND (typeof(p.stock_quantity) NOT IN ('integer','real') OR p.stock_quantity < 0 OR ABS(p.stock_quantity - COALESCE((SELECT SUM(q.quantity) FROM stock_location_qty q WHERE q.product_id=p.id),0)) > 0.000000001
        OR EXISTS (SELECT 1 FROM stock_location_qty q WHERE q.product_id=p.id AND (typeof(q.quantity) NOT IN ('integer','real') OR q.quantity < 0))))
    THEN 1 ELSE 0 END`).bind(marker);
}
