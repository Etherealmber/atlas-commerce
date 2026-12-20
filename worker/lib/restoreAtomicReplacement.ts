import { restoreSnapshotAssertions, restoreTypedSnapshotAssertions } from './restoreSnapshotGuard';
import type { TypedRestoreTable } from './typedRestoreSnapshot';
import { DELIVERY_NOTE_CLEANUP_TRIGGER_SQL, DELIVERY_NOTE_CLEANUP_MIGRATION_SQL } from './deliveryNoteTrigger';
import { hashCanonicalPayload } from './idempotency';
import { PRODUCTS_FTS_TABLE_SQL, PRODUCTS_FTS_INSERT_SQL, PRODUCTS_FTS_DELETE_SQL, PRODUCTS_FTS_UPDATE_SQL } from './productSearchSchema';
import { RECEIPT_HISTORY_TABLES, RECEIPT_RESTORE_GROUP, receiptConsistencyAssertion } from './restoreReceiptGroup';

const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
export const MAX_ROWS = 5000;
export const MAX_BYTES = 8 * 1024 * 1024;

/** True when a payload fits the single-request bounded replacement. */
export function fitsAtomicRestoreSize(order: string[], tables: Record<string, unknown>): boolean {
  try { assertAtomicRestoreSize(order, tables); return true; } catch { return false; }
}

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

/** Selection rules shared by the bounded and staged restore modes. */
export function validateRestoreSelection(jobId: string, order: string[], tables: Record<string, unknown>, allowed: ReadonlySet<string>): { touchedReceiptGroup: boolean; completeReceiptGroup: boolean } {
  if (!jobId || !order.length || new Set(order).size !== order.length || order.some(t => !IDENT.test(t) || !allowed.has(t))) throw new Error('RESTORE_INVALID_TABLE');
  if (order.some(t => !Array.isArray(tables[t]))) throw new Error('RESTORE_TABLE_MISSING');
  if (order.some(t => SECURITY_SENSITIVE_TABLES.has(t))) throw new Error('RESTORE_SECURITY_TABLE_BLOCKED');
  const touchedReceiptGroup = RECEIPT_RESTORE_GROUP.some(t => order.includes(t));
  const completeReceiptGroup = RECEIPT_RESTORE_GROUP.every(t => order.includes(t));
  if (touchedReceiptGroup && !completeReceiptGroup && RECEIPT_HISTORY_TABLES.some(t => Array.isArray(tables[t]) && (tables[t] as unknown[]).length > 0)) throw new Error('RESTORE_RECEIPT_GROUP_INCOMPLETE');
  return { touchedReceiptGroup, completeReceiptGroup };
}

/** Validate one restore row against live column names. */
export function validatedRestoreRow(row: unknown, cols: ReadonlySet<string>): { keys: string[]; values: (string | number | null)[] } {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('RESTORE_INVALID_TABLE');
  const keys = Object.keys(row);
  if (!keys.length || keys.length > 100 || keys.some(k => !IDENT.test(k) || !cols.has(k) || ['__proto__', 'constructor', 'prototype'].includes(k))) throw new Error('RESTORE_INVALID_TABLE');
  const values = keys.map(k => (row as Record<string, unknown>)[k]);
  if (values.some(v => v !== null && (typeof v !== 'string' && (typeof v !== 'number' || !Number.isFinite(v))))) throw new Error('RESTORE_INVALID_TABLE');
  return { keys, values: values as (string | number | null)[] };
}

/** Live column names for a restore table; empty schemas fail closed. */
export async function restoreTableColumns(db: D1Database, table: string): Promise<Set<string>> {
  if (!IDENT.test(table)) throw new Error('RESTORE_INVALID_TABLE');
  const info = await db.prepare(`PRAGMA table_info(${table})`).all();
  const cols = new Set((info.results || []).map((row: any) => String(row.name)));
  if (!cols.size) throw new Error('RESTORE_SCHEMA_UNAVAILABLE');
  return cols;
}

/** Refuse DELETE triggers or cascades that could reach unselected tables. It
 * runs inside the replacement transaction, including racing schema changes. */
export function restoreSchemaGuardStatement(db: D1Database, jobId: string, order: string[]): D1PreparedStatement {
  // SQLite stores DDL without IF NOT EXISTS. Match the full source, not just
  // names: a spoofed or modified trigger must never gain an exemption.
  const fts = [PRODUCTS_FTS_INSERT_SQL, PRODUCTS_FTS_DELETE_SQL, PRODUCTS_FTS_UPDATE_SQL].map(sql => sql.replace(' IF NOT EXISTS', ''));
  const ftsTable = PRODUCTS_FTS_TABLE_SQL.replace(' IF NOT EXISTS', '');
  const deliveryTriggers = [DELIVERY_NOTE_CLEANUP_TRIGGER_SQL, DELIVERY_NOTE_CLEANUP_MIGRATION_SQL].map(sql => sql.replace(' IF NOT EXISTS', ''));
  const deliveryGroup = ['invoices', 'delivery_notes', 'delivery_note_items'].every(t => order.includes(t));
  return db.prepare(`INSERT INTO restore_atomic_assertions(marker, ok) SELECT ?, CASE WHEN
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
      THEN 1 ELSE 0 END`).bind(jobId, JSON.stringify(order), JSON.stringify(fts), ftsTable, deliveryGroup ? 1 : 0, JSON.stringify(deliveryTriggers), JSON.stringify(order), ftsTable, JSON.stringify(fts), JSON.stringify(order), JSON.stringify(order));
}

/** Post-replacement consistency checks shared by the bounded and staged modes. */
export function restoreTailStatements(db: D1Database, jobId: string, order: string[], receipt: { touchedReceiptGroup: boolean; completeReceiptGroup: boolean }): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  const guard = `restore:${jobId}`;
  if (['invoices', 'delivery_notes', 'delivery_note_items'].every(t => order.includes(t))) {
    // This historical schema does not declare foreign keys. Do not publish a
    // replacement containing dangling delivery-note relationships.
    stmts.push(db.prepare(`INSERT INTO restore_atomic_assertions(marker, ok) SELECT ?, CASE WHEN
      NOT EXISTS (SELECT 1 FROM delivery_notes d WHERE d.invoice_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.id=d.invoice_id))
      AND NOT EXISTS (SELECT 1 FROM delivery_note_items di WHERE NOT EXISTS (SELECT 1 FROM delivery_notes d WHERE d.id=di.delivery_note_id))
      THEN 1 ELSE 0 END`).bind(`${jobId}:delivery`));
    stmts.push(db.prepare(`DELETE FROM restore_atomic_assertions WHERE marker = ?`).bind(`${jobId}:delivery`));
  }
  if (receipt.touchedReceiptGroup && receipt.completeReceiptGroup) stmts.push(receiptConsistencyAssertion(db, guard));
  if (receipt.touchedReceiptGroup) stmts.push(db.prepare(`DELETE FROM bill_receipt_assertions WHERE marker = ?`).bind(guard));
  stmts.push(db.prepare(`DELETE FROM restore_atomic_assertions WHERE marker = ?`).bind(jobId));
  return stmts;
}

/** A partial receipt replacement must not touch live receipt history. */
export function restorePartialReceiptGuard(db: D1Database, jobId: string): D1PreparedStatement {
  return db.prepare(`INSERT INTO bill_receipt_assertions(marker, ok) SELECT ?, CASE WHEN ${RECEIPT_HISTORY_TABLES.map(t => `NOT EXISTS (SELECT 1 FROM ${t})`).join(' AND ')} THEN 1 ELSE 0 END`).bind(`restore:${jobId}`);
}

/** Do not expose database error text, which can contain customer data. */
export function restoreBatchFailure(error: unknown): Error {
  const known = new Set(['RESTORE_FOREIGN_KEY_CONSTRAINT', 'RESTORE_BATCH_FAILED']);
  const details: string[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 4 || value == null || seen.has(value)) return;
    if (typeof value === 'string') { details.push(value.slice(0, 2000)); return; }
    if (typeof value !== 'object') return;
    seen.add(value);
    const record = value as Record<string, unknown>;
    for (const key of ['message', 'error', 'cause']) visit(record[key], depth + 1);
  };
  visit(error, 0);
  const code = details.find(value => known.has(value));
  const safeCode = code || (details.some(value => /FOREIGN KEY constraint failed|SQLITE_CONSTRAINT_FOREIGNKEY/i.test(value))
    ? 'RESTORE_FOREIGN_KEY_CONSTRAINT'
    : 'RESTORE_BATCH_FAILED');
  return new Error(safeCode, { cause: error });
}

/** Preserve a safe database diagnostic returned in a D1 batch result. */
export function assertRestoreBatchSucceeded(results: unknown, expectedCount: number): void {
  if (!Array.isArray(results) || results.length !== expectedCount) throw new Error('RESTORE_BATCH_FAILED');
  for (const result of results) {
    if (!result || typeof result !== 'object' || (result as { success?: unknown }).success !== true) {
      throw restoreBatchFailure(result);
    }
  }
}

/** Only complete, exactly representable rows are eligible. Values must already
 * match authenticated typed safety evidence; the live match is then asserted
 * again in the publication transaction. Unsupported values use replacement. */
function matchesTypedEvidence(order: string[], tables: Record<string, unknown>, typed: Record<string, TypedRestoreTable>): boolean {
  const encoder = new TextEncoder();
  for (const table of order) {
    const evidence = typed[table];
    if (!evidence || !Array.isArray(evidence.columns) || !Array.isArray(evidence.rows)) return false;
    const payload = tables[table] as unknown[];
    if (payload.length !== evidence.rows.length) return false;
    const converted: string[] = [];
    for (const row of payload) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
      const object = row as Record<string, unknown>;
      if (Object.keys(object).length !== evidence.columns.length || evidence.columns.some(c => !Object.hasOwn(object, c))) return false;
      const cells: [string, string | null][] = [];
      for (const column of evidence.columns) {
        const v = object[column];
        if (v === null) cells.push(['null', null]);
        else if (typeof v === 'number' && Number.isSafeInteger(v) && !Object.is(v, -0)) cells.push(['integer', String(v)]);
        else if (typeof v === 'string' && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(v)) {
          cells.push(['text', Array.from(encoder.encode(v), b => b.toString(16).padStart(2, '0')).join('').toUpperCase()]);
        } else return false;
      }
      converted.push(JSON.stringify(cells));
    }
    if (JSON.stringify(converted.sort()) !== JSON.stringify(evidence.rows.map(row => JSON.stringify(row)).sort())) return false;
  }
  return true;
}

/** A bounded replacement of every selected table in one D1 transaction. */
export async function restoreAtomicReplacement(db: D1Database, jobId: string, order: string[], tables: Record<string, unknown>, allowed: ReadonlySet<string>, expected?: { tables: Record<string, unknown>; schema: Record<string, string> } | { typed: Record<string, TypedRestoreTable>; schema: Record<string, string>; absent?: string[] }): Promise<{ rows: number; alreadyApplied: boolean }> {
  const { touchedReceiptGroup, completeReceiptGroup } = validateRestoreSelection(jobId, order, tables, allowed);
  if (expected && 'typed' in expected && expected.absent?.some(t => !allowed.has(t))) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
  const rows = order.reduce((n, t) => n + (tables[t] as unknown[]).length, 0);
  assertAtomicRestoreSize(order, tables);
  const hash = await hashCanonicalPayload({ order, tables });
  // This marker is not in restore payloads. It is committed with the data,
  // preventing an alarm retry from replaying destructive replacement writes.
  let existing: { payload_hash: string } | null;
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS restore_atomic_commits (job_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL)`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS restore_atomic_assertions (marker TEXT PRIMARY KEY, ok INTEGER NOT NULL CHECK(ok=1))`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS restore_atomic_noops (job_id TEXT PRIMARY KEY)`).run();
    existing = await db.prepare(`SELECT payload_hash FROM restore_atomic_commits WHERE job_id = ?`).bind(jobId).first() as typeof existing;
  } catch { throw new Error('RESTORE_COMMIT_UNCERTAIN'); }
  if (existing) {
    if (existing.payload_hash !== hash) throw new Error('RESTORE_JOB_CONFLICT');
    return { rows, alreadyApplied: true };
  }
  const stmts: D1PreparedStatement[] = [
    db.prepare(`PRAGMA defer_foreign_keys = ON`),
    db.prepare(`INSERT INTO restore_atomic_commits(job_id, payload_hash) VALUES (?, ?)`).bind(jobId, hash),
    restoreSchemaGuardStatement(db, jobId, order),
  ];
  // Compare captured selected tables inside the very same D1 transaction as
  // replacement. Optional only for lower-level callers; the Worker consumer
  // supplies the authenticated typed safety evidence for a new job.
  if (expected) stmts.push(...await ('typed' in expected ? restoreTypedSnapshotAssertions(db, jobId, order, expected) : restoreSnapshotAssertions(db, jobId, order, expected)));
  if (touchedReceiptGroup && !completeReceiptGroup) {
    // A partial replacement must not touch live receipt history, even if a
    // receipt commits between initial validation and the transaction.
    stmts.push(restorePartialReceiptGuard(db, jobId));
  }
  const noChange = rows > 0 && !!expected && 'typed' in expected && matchesTypedEvidence(order, tables, expected.typed);
  if (noChange) {
    for (const table of order) {
      const cols = await restoreTableColumns(db, table);
      for (const row of tables[table] as unknown[]) validatedRestoreRow(row, cols);
    }
    // Commit this marker atomically with the live typed/schema assertions. No
    // selected business table is written on this path, including on retries.
    stmts.push(db.prepare(`INSERT INTO restore_atomic_noops(job_id) VALUES (?)`).bind(jobId));
  } else {
    for (let i = order.length - 1; i >= 0; i--) stmts.push(db.prepare(`DELETE FROM ${order[i]}`));
    for (const table of order) {
      const cols = await restoreTableColumns(db, table);
      for (const row of tables[table] as unknown[]) {
        const { keys, values } = validatedRestoreRow(row, cols);
        stmts.push(db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).bind(...values));
      }
    }
  }
  stmts.push(...restoreTailStatements(db, jobId, order, { touchedReceiptGroup, completeReceiptGroup }));
  try {
    const results = await db.batch(stmts);
    assertRestoreBatchSucceeded(results, stmts.length);
  } catch (error) {
    // A lost response can mean the transaction committed. Consult the marker;
    // if the check itself fails the caller must keep the result indeterminate.
    let marker: { payload_hash: string } | null;
    try { marker = await db.prepare(`SELECT payload_hash FROM restore_atomic_commits WHERE job_id = ?`).bind(jobId).first() as typeof marker; }
    catch { throw new Error('RESTORE_COMMIT_UNCERTAIN'); }
    if (marker?.payload_hash === hash) return { rows, alreadyApplied: true };
    if (marker) throw new Error('RESTORE_JOB_CONFLICT', { cause: error });
    throw restoreBatchFailure(error);
  }
  return { rows, alreadyApplied: false };
}
