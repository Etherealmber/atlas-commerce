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
        GROUP BY l.product_id HAVING p.id IS NULL
          OR COALESCE(p.stock_quantity, 0) < SUM(l.quantity)
      )
      AND NOT EXISTS (
        SELECT 1 FROM bill_receipt_lines l LEFT JOIN stock_location_qty q
          ON q.product_id = l.product_id AND q.location_id = l.location_id
        WHERE l.bill_id = ? AND l.reversed_at IS NULL AND l.stock_applied = 1
        GROUP BY l.product_id, l.location_id HAVING q.product_id IS NULL OR COALESCE(q.quantity, 0) < SUM(l.quantity)
      ) THEN 1 ELSE 0 END`).bind(marker, billId, billNumber, previousStatus, billId, billId, billId, billId, billId),
    // A previously tracked receipt is reversed against its recorded stock even
    // if tracking was later disabled. Both global and location stock must exist.
    // Each location receives its own movement; cumulative totals make the
    // before/after trail coherent even when one product has multiple locations.
    db.prepare(`WITH grouped AS (
      SELECT product_id, location_id, SUM(quantity) AS qty FROM bill_receipt_lines
      WHERE bill_id = ? AND reversed_at IS NULL AND stock_applied = 1 GROUP BY product_id, location_id
    ), movement AS (
      SELECT g.*, p.stock_quantity AS total,
        SUM(g.qty) OVER (PARTITION BY g.product_id ORDER BY g.location_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS consumed
      FROM grouped g JOIN products p ON p.id = g.product_id
    ) INSERT INTO stock_movements(product_id, type, quantity, previous_quantity, new_quantity, reason, reference, created_by, location_id)
      SELECT product_id, 'out', qty, total - consumed + qty, total - consumed, ?, ?, ?, location_id FROM movement`)
      .bind(billId, action === 'cancel' ? 'Annulation réception achat' : 'Suppression réception achat', billNumber, actor),
    db.prepare(`UPDATE stock_location_qty SET quantity = quantity - COALESCE((SELECT SUM(l.quantity) FROM bill_receipt_lines l
      WHERE l.bill_id = ? AND l.reversed_at IS NULL AND l.stock_applied = 1
        AND l.product_id = stock_location_qty.product_id AND l.location_id = stock_location_qty.location_id), 0)
      WHERE EXISTS (SELECT 1 FROM bill_receipt_lines l WHERE l.bill_id = ? AND l.reversed_at IS NULL AND l.stock_applied = 1
        AND l.product_id = stock_location_qty.product_id AND l.location_id = stock_location_qty.location_id)`).bind(billId, billId),
    db.prepare(`UPDATE products SET stock_quantity = stock_quantity - COALESCE((SELECT SUM(l.quantity) FROM bill_receipt_lines l
      WHERE l.bill_id = ? AND l.reversed_at IS NULL AND l.stock_applied = 1 AND l.product_id = products.id), 0), updated_at = datetime('now')
      WHERE EXISTS (SELECT 1 FROM bill_receipt_lines l WHERE l.bill_id = ? AND l.reversed_at IS NULL AND l.stock_applied = 1 AND l.product_id = products.id)`).bind(billId, billId),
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
  stmts.push(db.prepare(`DELETE FROM bill_receipt_assertions WHERE marker = ?`).bind(marker));
  await db.batch(stmts);
}
