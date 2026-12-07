/** Atomic cancellation/deletion for bills whose received quantities have complete location history. */
export async function reverseBillReceipts(db: D1Database, input: {
  billId: string; billNumber: string; previousStatus: string | null; action: 'cancel' | 'delete'; actor: string; amountPaid: number | null;
}) {
  const { billId, billNumber, previousStatus, action, actor, amountPaid } = input;
  const marker = crypto.randomUUID();
  const stmts: D1PreparedStatement[] = [
    db.prepare(`INSERT INTO bill_receipt_assertions (marker, ok) SELECT ?, CASE WHEN
      EXISTS (SELECT 1 FROM bills WHERE id = ? AND number = ? AND status IS ? AND COALESCE(amount_paid, 0) = 0)
      AND NOT EXISTS (SELECT 1 FROM bill_payments WHERE bill_id = ?)
      AND NOT EXISTS (
        SELECT 1 FROM bill_items i WHERE i.bill_id = ? AND (
          COALESCE(i.qty_received, 0) < 0 OR
          ABS(COALESCE(i.qty_received, 0) - COALESCE((SELECT SUM(l.quantity) FROM bill_receipt_lines l
            WHERE l.bill_id = i.bill_id AND l.bill_item_id = i.id AND l.reversed_at IS NULL), 0)) > 0.000000001
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM bill_receipt_lines l LEFT JOIN bill_items i ON i.id = l.bill_item_id AND i.bill_id = l.bill_id
        WHERE l.bill_id = ? AND l.reversed_at IS NULL AND (i.id IS NULL OR i.product_id IS NOT l.product_id)
      )
      AND NOT EXISTS (
        SELECT 1 FROM bill_receipt_lines l LEFT JOIN products p ON p.id = l.product_id
        WHERE l.bill_id = ? AND l.reversed_at IS NULL AND l.stock_applied = 1
        GROUP BY l.product_id HAVING p.id IS NULL OR p.stock_quantity IS NULL OR p.stock_quantity < 0
          OR COALESCE(p.stock_quantity, 0) + 0.000000001 < SUM(l.quantity)
      )
      AND NOT EXISTS (
        SELECT 1 FROM products p WHERE EXISTS (SELECT 1 FROM bill_receipt_lines l
          WHERE l.bill_id = ? AND l.product_id = p.id AND l.reversed_at IS NULL AND l.stock_applied = 1)
          AND (typeof(p.stock_quantity) NOT IN ('integer', 'real') OR
            ABS(p.stock_quantity - COALESCE((SELECT SUM(q.quantity) FROM stock_location_qty q WHERE q.product_id=p.id), 0)) > 0.000000001 OR
            EXISTS (SELECT 1 FROM stock_location_qty q WHERE q.product_id=p.id AND (typeof(q.quantity) NOT IN ('integer','real') OR q.quantity < 0)))
      )
      AND NOT EXISTS (
        SELECT 1 FROM bill_receipt_lines l LEFT JOIN stock_location_qty q
          ON q.product_id = l.product_id AND q.location_id = l.location_id
        WHERE l.bill_id = ? AND l.reversed_at IS NULL AND l.stock_applied = 1
        GROUP BY l.product_id, l.location_id HAVING q.product_id IS NULL OR q.quantity IS NULL OR q.quantity < 0 OR COALESCE(q.quantity, 0) + 0.000000001 < SUM(l.quantity)
      ) THEN 1 ELSE 0 END`).bind(marker, billId, billNumber, previousStatus, billId, billId, billId, billId, billId, billId),
    // Allocate a small rounding shortfall consistently across the original
    // locations. The same quantities drive movements and both stock updates.
    // Genuine shortages are rejected by the assertion above.
    db.prepare(`WITH grouped AS (
      SELECT l.product_id, l.location_id, SUM(l.quantity) AS requested,
        COALESCE(q.quantity, 0) AS available, COALESCE(p.stock_quantity, 0) AS total
      FROM bill_receipt_lines l JOIN products p ON p.id = l.product_id
      JOIN stock_location_qty q ON q.product_id = l.product_id AND q.location_id = l.location_id
      WHERE l.bill_id = ? AND l.reversed_at IS NULL AND l.stock_applied = 1
      GROUP BY l.product_id, l.location_id
    ), capped AS (
      SELECT *, min(requested, max(0, available)) AS location_qty FROM grouped
    ), allocated AS (
      SELECT *, COALESCE(SUM(location_qty) OVER (PARTITION BY product_id ORDER BY location_id
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS prior,
        SUM(location_qty) OVER (PARTITION BY product_id) AS allocated_total FROM capped
    ) INSERT INTO bill_receipt_reversal_allocations (marker, product_id, location_id, quantity)
      SELECT ?, product_id, location_id, CASE WHEN total >= allocated_total THEN location_qty
        ELSE min(location_qty, max(0, total - prior)) END FROM allocated`)
      .bind(billId, marker),
    // A previously tracked receipt is reversed even if tracking was disabled.
    db.prepare(`WITH movement AS (
      SELECT a.*, p.stock_quantity AS total,
        SUM(a.quantity) OVER (PARTITION BY a.product_id ORDER BY a.location_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS consumed
      FROM bill_receipt_reversal_allocations a JOIN products p ON p.id = a.product_id WHERE a.marker = ?
    ) INSERT INTO stock_movements(product_id, type, quantity, previous_quantity, new_quantity, reason, reference, created_by, location_id)
      SELECT product_id, 'out', quantity, total - consumed + quantity, max(0, total - consumed), ?, ?, ?, location_id FROM movement`)
      .bind(marker, action === 'cancel' ? 'Annulation réception achat' : 'Suppression réception achat', billNumber, actor),
    db.prepare(`UPDATE stock_location_qty SET quantity = max(0, quantity - (SELECT a.quantity FROM bill_receipt_reversal_allocations a
      WHERE a.marker = ? AND a.product_id = stock_location_qty.product_id AND a.location_id = stock_location_qty.location_id))
      WHERE EXISTS (SELECT 1 FROM bill_receipt_reversal_allocations a WHERE a.marker = ?
        AND a.product_id = stock_location_qty.product_id AND a.location_id = stock_location_qty.location_id)`).bind(marker, marker),
    db.prepare(`UPDATE products SET stock_quantity = max(0, stock_quantity - (SELECT SUM(a.quantity) FROM bill_receipt_reversal_allocations a
      WHERE a.marker = ? AND a.product_id = products.id)), updated_at = datetime('now')
      WHERE EXISTS (SELECT 1 FROM bill_receipt_reversal_allocations a WHERE a.marker = ? AND a.product_id = products.id)`).bind(marker, marker),
    // Reject any unexpected divergence caused by the update statements or
    // schema triggers before committing any of the reversal's writes.
    db.prepare(`INSERT INTO bill_receipt_assertions(marker, ok) SELECT ?, CASE WHEN NOT EXISTS (
      SELECT 1 FROM (SELECT DISTINCT product_id FROM bill_receipt_reversal_allocations WHERE marker=?) a
      LEFT JOIN products p ON p.id=a.product_id
      WHERE p.id IS NULL OR (typeof(p.stock_quantity) NOT IN ('integer','real') OR p.stock_quantity < 0 OR
        ABS(p.stock_quantity - COALESCE((SELECT SUM(q.quantity) FROM stock_location_qty q WHERE q.product_id=p.id),0)) > 0.000000001 OR
        EXISTS (SELECT 1 FROM stock_location_qty q WHERE q.product_id=p.id AND (typeof(q.quantity) NOT IN ('integer','real') OR q.quantity < 0)))
    ) THEN 1 ELSE 0 END`).bind(`${marker}:stock`, marker),
    db.prepare(`INSERT INTO stock_location_revisions (product_id, location_id, revision, updated_at)
      SELECT product_id, location_id, 1, datetime('now') FROM bill_receipt_lines
      WHERE bill_id = ? AND reversed_at IS NULL AND stock_applied = 1 GROUP BY product_id, location_id
      ON CONFLICT(product_id, location_id) DO UPDATE SET revision = stock_location_revisions.revision + 1, updated_at = datetime('now')`).bind(billId),
    db.prepare(`INSERT INTO bill_receipt_reversals (bill_id, bill_number, action, actor) VALUES (?, ?, ?, ?)`).bind(billId, billNumber, action, actor),
    db.prepare(`UPDATE bill_receipt_lines SET reversed_at = datetime('now'), reversal_id = last_insert_rowid() WHERE bill_id = ? AND reversed_at IS NULL`).bind(billId),
  ];
  if (action === 'cancel') {
    stmts.push(db.prepare(`UPDATE bill_items SET qty_received = 0 WHERE bill_id = ?`).bind(billId));
    stmts.push(db.prepare(`UPDATE bills SET status = 'cancelled', receive_status = 'pending', amount_paid = COALESCE(?, amount_paid), updated_at = datetime('now') WHERE id = ?`).bind(amountPaid, billId));
  } else {
    stmts.push(db.prepare(`DELETE FROM bill_items WHERE bill_id = ?`).bind(billId));
    stmts.push(db.prepare(`DELETE FROM bills WHERE id = ?`).bind(billId));
  }
  stmts.push(db.prepare(`DELETE FROM bill_receipt_reversal_allocations WHERE marker = ?`).bind(marker));
  stmts.push(db.prepare(`DELETE FROM bill_receipt_assertions WHERE marker IN (?, ?)`).bind(marker, `${marker}:stock`));
  await db.batch(stmts);
}
