import { hashCanonicalPayload } from './idempotency';
import { schemaOnceForDb } from './schema';

/** Permanent replay records: do not expire financial stock operations. */
export async function ensureBillReceiptOperations(db: D1Database) {
  await schemaOnceForDb(db, 'bill_receipt_operations_v4', async () => {
    await db.prepare(`CREATE TABLE IF NOT EXISTS bill_receipt_operations (
      operation_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL,
      bill_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS bill_receipt_assertions (
      marker TEXT PRIMARY KEY, ok INTEGER NOT NULL CHECK(ok = 1)
    )`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS bill_receipt_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT NOT NULL, bill_id INTEGER NOT NULL,
      bill_item_id INTEGER NOT NULL, product_id INTEGER, location_id INTEGER NOT NULL,
      quantity REAL NOT NULL CHECK(quantity > 0), stock_applied INTEGER NOT NULL CHECK(stock_applied IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now')), reversed_at TEXT, opening_received REAL, reversal_id INTEGER,
      UNIQUE(operation_id, bill_item_id)
    )`).run();
    const columns = await db.prepare(`PRAGMA table_info(bill_receipt_lines)`).all();
    const existing = new Set((columns.results || []).map((r: any) => String(r.name)));
    for (const [column, type] of [['opening_received', 'REAL'], ['reversal_id', 'INTEGER']] as const) {
      if (existing.has(column)) continue;
      try { await db.prepare(`ALTER TABLE bill_receipt_lines ADD COLUMN ${column} ${type}`).run(); }
      catch (error) { if (!/duplicate column name/i.test(String((error as Error)?.message || error))) throw error; }
    }
    // Scratch allocations exist only inside the reversal transaction and are
    // removed before commit. They keep stock and movement deductions identical.
    await db.prepare(`CREATE TABLE IF NOT EXISTS bill_receipt_reversal_allocations (
      marker TEXT NOT NULL, product_id INTEGER NOT NULL, location_id INTEGER NOT NULL,
      quantity REAL NOT NULL CHECK(quantity >= 0), PRIMARY KEY(marker, product_id, location_id)
    )`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_bill_receipt_lines_bill_active ON bill_receipt_lines(bill_id, reversed_at)`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS bill_receipt_reversals (
      id INTEGER PRIMARY KEY AUTOINCREMENT, bill_id INTEGER NOT NULL, bill_number TEXT NOT NULL,
      action TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`).run();
  });
}

export async function billReceiptHash(billId: string, body: unknown, actor: string) {
  return hashCanonicalPayload({ billId, body, actor });
}

export async function findBillReceiptOperation(db: D1Database, operationId: string) {
  return await db.prepare(`SELECT request_hash, bill_id FROM bill_receipt_operations WHERE operation_id = ?`)
    .bind(operationId).first() as { request_hash: string; bill_id: number } | null;
}

export type ReceiptLine = { id: number; productId: number | null; quantity: number; received: number; delta: number };

/**
 * All receipt, location, global stock, movement and replay changes are committed
 * by one D1 batch. Assertions recheck the caller's snapshot inside the batch.
 * This does not make other legacy bill cancellation / deletion paths atomic.
 */
export async function commitBillReceipt(db: D1Database, input: {
  billId: string; billNumber: string; actor: string; operationId: string; hash: string;
  locationId: number; lines: ReceiptLine[];
}) {
  const { billId, billNumber, actor, operationId, hash, locationId, lines } = input;
  const marker = crypto.randomUUID();
  const stmts: D1PreparedStatement[] = [
    db.prepare(`INSERT INTO bill_receipt_operations (operation_id, request_hash, bill_id) VALUES (?, ?, ?)`).bind(operationId, hash, billId),
    db.prepare(`INSERT INTO bill_receipt_assertions (marker, ok) SELECT ?, CASE WHEN
      EXISTS (SELECT 1 FROM bills WHERE id = ? AND COALESCE(status, '') <> 'cancelled' AND number = ?)
      AND EXISTS (SELECT 1 FROM stock_locations WHERE id = ? AND COALESCE(is_active, 1) = 1)
      THEN 1 ELSE 0 END`).bind(marker, billId, billNumber, locationId),
  ];
  lines.forEach((line, index) => {
    const rowMarker = `${marker}:${index}`;
    stmts.push(db.prepare(`INSERT INTO bill_receipt_assertions (marker, ok) SELECT ?, CASE WHEN
      EXISTS (SELECT 1 FROM bill_items WHERE id = ? AND bill_id = ? AND quantity IS ?
        AND COALESCE(qty_received, 0) IS ? AND product_id IS ?)
      AND (? IS NULL OR EXISTS (SELECT 1 FROM products WHERE id = ?))
      AND ? + 0.000000001 >= COALESCE((SELECT SUM(quantity) FROM bill_receipt_lines WHERE bill_id = ? AND bill_item_id = ? AND reversed_at IS NULL), 0)
      THEN 1 ELSE 0 END`).bind(rowMarker, line.id, billId, line.quantity, line.received, line.productId, line.productId, line.productId, line.received, billId, line.id));
    stmts.push(db.prepare(`UPDATE bill_items SET qty_received = ? WHERE id = ? AND bill_id = ?`).bind(line.received + line.delta, line.id, billId));
    stmts.push(db.prepare(`INSERT INTO bill_receipt_lines (operation_id, bill_id, bill_item_id, product_id, location_id, quantity, stock_applied, opening_received)
      SELECT ?, ?, ?, ?, ?, ?, COALESCE((SELECT CASE WHEN track_inventory = 1 THEN 1 ELSE 0 END FROM products WHERE id = ?), 0),
        CASE WHEN ABS(? - COALESCE(SUM(quantity), 0)) <= 0.000000001 THEN 0 ELSE ? - COALESCE(SUM(quantity), 0) END
      FROM bill_receipt_lines WHERE bill_id = ? AND bill_item_id = ? AND reversed_at IS NULL`)
      .bind(operationId, billId, line.id, line.productId, locationId, line.delta, line.productId, line.received, line.received, billId, line.id));
    if (line.productId) {
      const product = line.productId;
      // Preserve the legacy placement seeding behavior before updating the total.
      stmts.push(db.prepare(`INSERT INTO stock_location_qty (location_id, product_id, quantity)
        SELECT ?, id, stock_quantity FROM products WHERE id = ? AND track_inventory = 1
        AND COALESCE(stock_quantity, 0) > 0 AND NOT EXISTS (SELECT 1 FROM stock_location_qty WHERE product_id = ?)`)
        .bind(locationId, product, product));
      stmts.push(db.prepare(`INSERT INTO stock_movements (product_id, type, quantity, previous_quantity, new_quantity, reason, reference, created_by, location_id)
        SELECT id, 'purchase', ?, COALESCE(stock_quantity, 0), COALESCE(stock_quantity, 0) + ?, ?, ?, ?, ?
        FROM products WHERE id = ? AND track_inventory = 1`)
        .bind(line.delta, line.delta, `Réception ${billNumber}`, billNumber, actor, locationId, product));
      stmts.push(db.prepare(`INSERT INTO stock_location_qty (location_id, product_id, quantity)
        SELECT ?, id, ? FROM products WHERE id = ? AND track_inventory = 1
        ON CONFLICT(location_id, product_id) DO UPDATE SET quantity = stock_location_qty.quantity + excluded.quantity`)
        .bind(locationId, line.delta, product));
      stmts.push(db.prepare(`UPDATE products SET stock_quantity = COALESCE(stock_quantity, 0) + ?, updated_at = datetime('now') WHERE id = ? AND track_inventory = 1`)
        .bind(line.delta, product));
      stmts.push(db.prepare(`INSERT INTO stock_location_revisions (product_id, location_id, revision, updated_at)
        SELECT id, ?, 1, datetime('now') FROM products WHERE id = ? AND track_inventory = 1
        ON CONFLICT(product_id, location_id) DO UPDATE SET revision = stock_location_revisions.revision + 1, updated_at = datetime('now')`)
        .bind(locationId, product));
    }
    stmts.push(db.prepare(`DELETE FROM bill_receipt_assertions WHERE marker = ?`).bind(rowMarker));
  });
  stmts.push(db.prepare(`UPDATE bills SET receive_status = CASE
    WHEN NOT EXISTS (SELECT 1 FROM bill_items WHERE bill_id = ? AND COALESCE(qty_received, 0) + 0.000000001 < quantity) THEN 'matched'
    WHEN EXISTS (SELECT 1 FROM bill_items WHERE bill_id = ? AND COALESCE(qty_received, 0) > 0) THEN 'partial'
    ELSE 'pending' END WHERE id = ?`).bind(billId, billId, billId));
  stmts.push(db.prepare(`DELETE FROM bill_receipt_assertions WHERE marker = ?`).bind(marker));
  await db.batch(stmts);
}

/** Fail closed if a restored replay marker has no corresponding receipt history. */
export async function verifyReceiptReplay(db: D1Database, operationId: string, billId: string, items: unknown): Promise<boolean> {
  if (!Array.isArray(items) || !items.length || items.length > 50) return false;
  const { results } = await db.prepare(`SELECT l.bill_id, l.bill_item_id, l.product_id, l.quantity, l.reversed_at, l.opening_received, l.reversal_id,
    i.id AS current_item_id, i.product_id AS current_product_id, COALESCE(i.qty_received, 0) AS current_received,
    (SELECT COALESCE(SUM(active.quantity), 0) FROM bill_receipt_lines active WHERE active.bill_id = l.bill_id AND active.bill_item_id = l.bill_item_id AND active.reversed_at IS NULL) AS active_total,
    (SELECT COUNT(*) FROM bill_receipt_reversals r WHERE r.id = l.reversal_id AND r.bill_id = l.bill_id) AS reversals
    FROM bill_receipt_lines l LEFT JOIN bill_items i ON i.id = l.bill_item_id AND i.bill_id = l.bill_id WHERE l.operation_id = ?`).bind(operationId).all();
  if (!results || results.length !== items.length) return false;
  const expected = new Map<number, number>();
  for (const raw of items) {
    const itemId = Number(raw?.bill_item_id ?? raw?.id), quantity = Number(raw?.qty_received ?? raw?.quantity);
    if (!Number.isSafeInteger(itemId) || itemId <= 0 || !Number.isFinite(quantity) || quantity <= 0 || expected.has(itemId)) return false;
    expected.set(itemId, quantity);
  }
  return (results as any[]).every(line => {
    const id = Number(line.bill_item_id), wanted = expected.get(id);
    if (Number(line.bill_id) !== Number(billId) || wanted == null || !Number.isFinite(Number(line.quantity)) || Math.abs(Number(line.quantity) - wanted) > 1e-9) return false;
    if (line.reversed_at) return Number(line.reversals) > 0;
    return line.current_item_id != null && line.current_product_id === line.product_id && Number.isFinite(Number(line.opening_received ?? 0)) && Number.isFinite(Number(line.current_received)) && Number.isFinite(Number(line.active_total)) && Number(line.opening_received ?? 0) >= 0 && Math.abs(Number(line.current_received) - Number(line.active_total) - Number(line.opening_received ?? 0)) <= 1e-9;
  });
}
