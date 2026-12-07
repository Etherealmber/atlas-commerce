import { restoreSnapshotAssertions, restoreTypedSnapshotAssertions } from './restoreSnapshotGuard';
import type { TypedRestoreTable } from './typedRestoreSnapshot';
import { DELIVERY_NOTE_CLEANUP_TRIGGER_SQL, DELIVERY_NOTE_CLEANUP_MIGRATION_SQL } from './deliveryNoteTrigger';
import { hashCanonicalPayload } from './idempotency';
import { PRODUCTS_FTS_TABLE_SQL, PRODUCTS_FTS_INSERT_SQL, PRODUCTS_FTS_DELETE_SQL, PRODUCTS_FTS_UPDATE_SQL } from './productSearchSchema';
import { RECEIPT_HISTORY_TABLES, RECEIPT_RESTORE_GROUP, receiptConsistencyAssertion } from './restoreReceiptGroup';

const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const MAX_ROWS = 5000;
const MAX_BYTES = 8 * 1024 * 1024;

/** Reject oversized payloads before writing decrypted work to R2. The same
 * bounds are checked again inside atomic replacement, which remains authoritative. */
export function assertAtomicRestoreSize(order: string[], tables: Record<string, unknown>): void {
  const rows = order.reduce((n, t) => n + (Array.isArray(tables[t]) ? (tables[t] as unknown[]).length : 0), 0);
  if (rows > MAX_ROWS || new TextEncoder().encode(JSON.stringify({ order, tables })).length > MAX_BYTES) throw new Error('RESTORE_TOO_LARGE');
}

// A backup can predate revocations or contain old security settings. Triggers
// are lazy-created and cannot be relied on to reject these tables by accident.
// Never silently omit them from a requested replacement.
export const SECURITY_SENSITIVE_TABLES: ReadonlySet<string> = new Set([
  'app_users', 'app_config', 'trusted_devices', 'webauthn_credentials',
  'api_keys', 'webhooks', 'push_tokens', 'idempotency_keys',
  'login_attempts', 'ip_reputation',
]);

/** A bounded replacement of every selected table in one D1 transaction. */
export async function restoreAtomicReplacement(db: D1Database, jobId: string, order: string[], tables: Record<string, unknown>, allowed: ReadonlySet<string>, expected?: { tables: Record<string, unknown>; schema: Record<string, string> } | { typed: Record<string, TypedRestoreTable>; schema: Record<string, string>; absent?: string[] }): Promise<{ rows: number; alreadyApplied: boolean }> {
  if (!jobId || !order.length || new Set(order).size !== order.length || order.some(t => !IDENT.test(t) || !allowed.has(t))) throw new Error('RESTORE_INVALID_TABLE');
  if (order.some(t => !Array.isArray(tables[t]))) throw new Error('RESTORE_TABLE_MISSING');
  if (order.some(t => SECURITY_SENSITIVE_TABLES.has(t))) throw new Error('RESTORE_SECURITY_TABLE_BLOCKED');
  const touchedReceiptGroup = RECEIPT_RESTORE_GROUP.some(t => order.includes(t));
  const completeReceiptGroup = RECEIPT_RESTORE_GROUP.every(t => order.includes(t));
  if (touchedReceiptGroup && !completeReceiptGroup && RECEIPT_HISTORY_TABLES.some(t => Array.isArray(tables[t]) && (tables[t] as unknown[]).length > 0)) throw new Error('RESTORE_RECEIPT_GROUP_INCOMPLETE');
  const rows = order.reduce((n, t) => n + (tables[t] as unknown[]).length, 0);
  assertAtomicRestoreSize(order, tables);
  const hash = await hashCanonicalPayload({ order, tables });
  // This marker is not in restore payloads. It is committed with the data,
  // preventing an alarm retry from replaying destructive replacement writes.
  let existing: { payload_hash: string } | null;
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS restore_atomic_commits (job_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL)`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS restore_atomic_assertions (marker TEXT PRIMARY KEY, ok INTEGER NOT NULL CHECK(ok=1))`).run();
    existing = await db.prepare(`SELECT payload_hash FROM restore_atomic_commits WHERE job_id = ?`).bind(jobId).first() as typeof existing;
  } catch { throw new Error('RESTORE_COMMIT_UNCERTAIN'); }
  if (existing) {
    if (existing.payload_hash !== hash) throw new Error('RESTORE_JOB_CONFLICT');
    return { rows, alreadyApplied: true };
  }
  // SQLite stores DDL without IF NOT EXISTS. Match the full source, not just
  // names: a spoofed or modified trigger must never gain an exemption.
  const fts = [PRODUCTS_FTS_INSERT_SQL, PRODUCTS_FTS_DELETE_SQL, PRODUCTS_FTS_UPDATE_SQL].map(sql => sql.replace(' IF NOT EXISTS', ''));
  const ftsTable = PRODUCTS_FTS_TABLE_SQL.replace(' IF NOT EXISTS', '');
  const deliveryTriggers = [DELIVERY_NOTE_CLEANUP_TRIGGER_SQL, DELIVERY_NOTE_CLEANUP_MIGRATION_SQL].map(sql => sql.replace(' IF NOT EXISTS', ''));
  const deliveryGroup = ['invoices', 'delivery_notes', 'delivery_note_items'].every(t => order.includes(t));
  const stmts: D1PreparedStatement[] = [
    db.prepare(`PRAGMA defer_foreign_keys = ON`),
    db.prepare(`INSERT INTO restore_atomic_commits(job_id, payload_hash) VALUES (?, ?)`).bind(jobId, hash),
    // DELETE triggers or cascades to unselected tables can destroy data not
    // represented by the snapshot. Refuse them inside the same transaction,
    // including schema changes racing with preflight.
    db.prepare(`INSERT INTO restore_atomic_assertions(marker, ok) SELECT ?, CASE WHEN
      NOT EXISTS (SELECT 1 FROM sqlite_master trig WHERE trig.type='trigger' AND trig.tbl_name IN (SELECT value FROM json_each(?))
        AND NOT (trig.tbl_name='products' AND trig.sql IN (SELECT value FROM json_each(?))
          AND EXISTS (SELECT 1 FROM sqlite_master fts WHERE fts.type='table' AND fts.name='products_fts' AND fts.sql = ?))
        AND NOT (trig.tbl_name='invoices' AND ? = 1 AND trig.sql IN (SELECT value FROM json_each(?))))
      AND (NOT EXISTS (SELECT 1 FROM json_each(?) WHERE value='products')
        OR NOT EXISTS (SELECT 1 FROM sqlite_master WHERE name='products_fts')
        OR (EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='products_fts' AND sql=?)
          AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='products' AND sql IN (SELECT value FROM json_each(?))) = 3))
      AND NOT EXISTS (SELECT 1 FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f
        WHERE m.type='table' AND m.name NOT GLOB '_cf_*' AND m.name NOT GLOB 'sqlite_*' AND f."table" IN (SELECT value FROM json_each(?))
          AND m.name NOT IN (SELECT value FROM json_each(?)) AND upper(f.on_delete) IN ('CASCADE','SET NULL','SET DEFAULT'))
      THEN 1 ELSE 0 END`).bind(jobId, JSON.stringify(order), JSON.stringify(fts), ftsTable, deliveryGroup ? 1 : 0, JSON.stringify(deliveryTriggers), JSON.stringify(order), ftsTable, JSON.stringify(fts), JSON.stringify(order), JSON.stringify(order)),
  ];
  // Compare captured selected tables inside the very same D1 transaction as
  // replacement. Optional only for lower-level callers; RestoreHub always
  // supplies the authenticated typed safety evidence for a new job.
  if (expected) stmts.push(...await ('typed' in expected ? restoreTypedSnapshotAssertions(db, jobId, order, expected) : restoreSnapshotAssertions(db, jobId, order, expected)));
  const guard = `restore:${jobId}`;
  if (touchedReceiptGroup && !completeReceiptGroup) {
    // A partial replacement must not touch live receipt history, even if a
    // receipt commits between initial validation and the transaction.
    stmts.push(db.prepare(`INSERT INTO bill_receipt_assertions(marker, ok) SELECT ?, CASE WHEN ${RECEIPT_HISTORY_TABLES.map(t => `NOT EXISTS (SELECT 1 FROM ${t})`).join(' AND ')} THEN 1 ELSE 0 END`).bind(guard));
  }
  for (let i = order.length - 1; i >= 0; i--) stmts.push(db.prepare(`DELETE FROM ${order[i]}`));
  for (const table of order) {
    const info = await db.prepare(`PRAGMA table_info(${table})`).all();
    const cols = new Set((info.results || []).map((row: any) => String(row.name)));
    if (!cols.size) throw new Error('RESTORE_SCHEMA_UNAVAILABLE');
    for (const row of tables[table] as unknown[]) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('RESTORE_INVALID_TABLE');
      const keys = Object.keys(row);
      if (!keys.length || keys.length > 100 || keys.some(k => !IDENT.test(k) || !cols.has(k) || ['__proto__', 'constructor', 'prototype'].includes(k))) throw new Error('RESTORE_INVALID_TABLE');
      const values = keys.map(k => (row as Record<string, unknown>)[k]);
      if (values.some(v => v !== null && (typeof v !== 'string' && (typeof v !== 'number' || !Number.isFinite(v))))) throw new Error('RESTORE_INVALID_TABLE');
      stmts.push(db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).bind(...values));
    }
  }
  if (deliveryGroup) {
    // This historical schema does not declare foreign keys. Do not publish a
    // replacement containing dangling delivery-note relationships.
    stmts.push(db.prepare(`INSERT INTO restore_atomic_assertions(marker, ok) SELECT ?, CASE WHEN
      NOT EXISTS (SELECT 1 FROM delivery_notes d WHERE d.invoice_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.id=d.invoice_id))
      AND NOT EXISTS (SELECT 1 FROM delivery_note_items di WHERE NOT EXISTS (SELECT 1 FROM delivery_notes d WHERE d.id=di.delivery_note_id))
      THEN 1 ELSE 0 END`).bind(`${jobId}:delivery`));
    stmts.push(db.prepare(`DELETE FROM restore_atomic_assertions WHERE marker = ?`).bind(`${jobId}:delivery`));
  }
  if (touchedReceiptGroup && completeReceiptGroup) stmts.push(receiptConsistencyAssertion(db, guard));
  if (touchedReceiptGroup) stmts.push(db.prepare(`DELETE FROM bill_receipt_assertions WHERE marker = ?`).bind(guard));
  stmts.push(db.prepare(`DELETE FROM restore_atomic_assertions WHERE marker = ?`).bind(jobId));
  try {
    const results = await db.batch(stmts);
    if (!Array.isArray(results) || results.length !== stmts.length || results.some(r => (r as { success?: boolean })?.success === false)) throw new Error('RESTORE_BATCH_FAILED');
  } catch (error) {
    // A lost response can mean the transaction committed. Consult the marker;
    // if the check itself fails the caller must keep the result indeterminate.
    let marker: { payload_hash: string } | null;
    try { marker = await db.prepare(`SELECT payload_hash FROM restore_atomic_commits WHERE job_id = ?`).bind(jobId).first() as typeof marker; }
    catch { throw new Error('RESTORE_COMMIT_UNCERTAIN'); }
    if (marker?.payload_hash === hash) return { rows, alreadyApplied: true };
    if (marker) throw new Error('RESTORE_JOB_CONFLICT', { cause: error });
    throw new Error('RESTORE_BATCH_FAILED', { cause: error });
  }
  return { rows, alreadyApplied: false };
}
