import { shadowStagedLimit, shadowStagedSurrogates, type RustShadowEnv } from './rustShadowDiagnostics';
import { hashCanonicalPayload } from './idempotency';
import { restoreAbsentTableAssertions } from './restoreSnapshotGuard';
import {
  assertRestoreBatchSucceeded, restoreBatchFailure, restorePartialReceiptGuard, restoreSchemaGuardStatement, restoreTableColumns, restoreTailStatements,
  validateRestoreSelection, validatedRestoreRow,
} from './restoreAtomicReplacement';
import { planTypedRestoreSnapshot, typedRestoreRowExpression } from './typedRestoreSnapshot';

/**
 * Staged restore for payloads that exceed the bounded single-request limit.
 *
 * Rows are written first to a job-scoped staging table, which live code never
 * reads. Publication remains one D1 transaction: it verifies the staged rows,
 * copies the current selected rows into a job-scoped pre-image, replaces the
 * selected tables from the staging table and records the commit marker. Any
 * failed assertion or constraint rolls back the whole transaction, so live
 * tables are either fully replaced or untouched. This mode does not fence
 * external writers or old deployed code during staging; their writes to the
 * selected tables are replaced at commit and preserved only in the pre-image.
 */
export const STAGED_MAX_ROWS = 50_000;
export const STAGED_MAX_BYTES = 32 * 1024 * 1024;
const CHUNK_ROWS = 500;
const CHUNK_BYTES = 512 * 1024;
const MAX_ROW_BYTES = 512 * 1024;
const MAX_RUNS = 400;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export type StagedLimits = { rows: number; bytes: number };
const DEFAULT_LIMITS: StagedLimits = { rows: STAGED_MAX_ROWS, bytes: STAGED_MAX_BYTES };

export function assertStagedRestoreSize(order: string[], tables: Record<string, unknown>, limits: StagedLimits = DEFAULT_LIMITS): void {
  const rows = order.reduce((n, t) => n + (Array.isArray(tables[t]) ? (tables[t] as unknown[]).length : 0), 0);
  if (rows > limits.rows || new TextEncoder().encode(JSON.stringify({ order, tables })).length > limits.bytes) throw new Error('RESTORE_TOO_LARGE');
}

export async function ensureStagedRestoreTables(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS restore_atomic_commits (job_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS restore_atomic_assertions (marker TEXT PRIMARY KEY, ok INTEGER NOT NULL CHECK(ok=1))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS restore_stage_rows (job_id TEXT NOT NULL, table_name TEXT NOT NULL, seq INTEGER NOT NULL, vals TEXT NOT NULL, PRIMARY KEY (job_id, table_name, seq))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS restore_preimage_tables (job_id TEXT NOT NULL, table_name TEXT NOT NULL, schema_sql TEXT NOT NULL, columns TEXT NOT NULL, PRIMARY KEY (job_id, table_name))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS restore_preimage_rows (id INTEGER PRIMARY KEY, job_id TEXT NOT NULL, table_name TEXT NOT NULL, typed TEXT NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS restore_preimage_rows_job ON restore_preimage_rows(job_id, id)`),
  ]);
}

type Run = { table: string; keys: string[]; from: number; to: number };

function planStage(order: string[], tables: Record<string, unknown>, columns: Map<string, Set<string>>, shadowEnv?: RustShadowEnv) {
  const runs: Run[] = [];
  const staged = new Map<string, string[]>();
  for (const table of order) {
    const cols = columns.get(table)!;
    const vals: string[] = [];
    let current: Run | null = null;
    (tables[table] as unknown[]).forEach((row, seq) => {
      const { keys, values } = validatedRestoreRow(row, cols);
      const validStrings = !values.some(v => typeof v === 'string' && LONE_SURROGATE.test(v));
      shadowStagedSurrogates(shadowEnv, values, validStrings);
      if (!validStrings) throw new Error('RESTORE_INVALID_TABLE');
      const json = JSON.stringify(values);
      const bytes = new TextEncoder().encode(json).length;
      shadowStagedLimit(shadowEnv, bytes, MAX_ROW_BYTES, bytes <= MAX_ROW_BYTES);
      if (bytes > MAX_ROW_BYTES) throw new Error('RESTORE_TOO_LARGE');
      vals.push(json);
      if (current && current.keys.join(',') === keys.join(',')) current.to = seq;
      else { current = { table, keys, from: seq, to: seq }; runs.push(current); }
    });
    staged.set(table, vals);
  }
  shadowStagedLimit(shadowEnv, runs.length, MAX_RUNS, runs.length <= MAX_RUNS);
  if (runs.length > MAX_RUNS) throw new Error('RESTORE_TOO_LARGE');
  return { runs, staged };
}

async function readMarker(db: D1Database, jobId: string): Promise<{ payload_hash: string } | null> {
  try { return await db.prepare(`SELECT payload_hash FROM restore_atomic_commits WHERE job_id = ?`).bind(jobId).first() as { payload_hash: string } | null; }
  catch { throw new Error('RESTORE_COMMIT_UNCERTAIN'); }
}

/** Remove non-live staging rows. Pre-images are removed only after export. */
export async function cleanupRestoreStage(db: D1Database, jobId: string): Promise<void> {
  try { await db.prepare(`DELETE FROM restore_stage_rows WHERE job_id = ?`).bind(jobId).run(); } catch { /* retried on next stage */ }
}

export async function restoreStagedReplacement(
  db: D1Database, jobId: string, order: string[], tables: Record<string, unknown>, allowed: ReadonlySet<string>,
  options: { absent?: string[]; limits?: StagedLimits; shadowEnv?: RustShadowEnv } = {},
): Promise<{ rows: number; alreadyApplied: boolean }> {
  const limits = options.limits || DEFAULT_LIMITS;
  const receipt = validateRestoreSelection(jobId, order, tables, allowed);
  const absent = options.absent || [];
  if (!Array.isArray(absent) || absent.length > 100 || new Set(absent).size !== absent.length || absent.some(t => typeof t !== 'string' || !allowed.has(t) || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(t) || order.includes(t))) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
  assertStagedRestoreSize(order, tables, limits);
  const rows = order.reduce((n, t) => n + (tables[t] as unknown[]).length, 0);
  const hash = await hashCanonicalPayload({ order, tables });
  try { await ensureStagedRestoreTables(db); } catch { throw new Error('RESTORE_COMMIT_UNCERTAIN'); }
  const existing = await readMarker(db, jobId);
  if (existing) {
    if (existing.payload_hash !== hash) throw new Error('RESTORE_JOB_CONFLICT');
    return { rows, alreadyApplied: true };
  }

  const columns = new Map<string, Set<string>>();
  for (const table of order) columns.set(table, await restoreTableColumns(db, table));
  const plans = await planTypedRestoreSnapshot(db, order);
  const schemaRows = await db.prepare(`SELECT name, sql FROM sqlite_master WHERE type='table' AND name IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(order)).all();
  const schema = new Map((schemaRows.results || []).map((r: any) => [String(r.name), String(r.sql || '')]));
  if (order.some(t => !schema.get(t))) throw new Error('RESTORE_SCHEMA_UNAVAILABLE');

  // A non-authoritative preflight for a clear error before staging. The
  // transaction below re-checks the captured pre-image itself.
  const counts = await db.batch(order.map(t => db.prepare(`SELECT count(*) AS n FROM "${t}"`)));
  const liveRows = counts.reduce((n, r: any) => n + Number(r?.results?.[0]?.n || 0), 0);
  if (liveRows > limits.rows) throw new Error('RESTORE_TOO_LARGE');

  const { runs, staged } = planStage(order, tables, columns, options.shadowEnv);
  // Staging rows are job-scoped and unreadable by live code. Only one restore
  // runs at a time, so rows for another job are abandoned scratch data.
  await db.batch([
    db.prepare(`DELETE FROM restore_stage_rows WHERE job_id = ?`).bind(jobId),
    db.prepare(`DELETE FROM restore_stage_rows WHERE job_id NOT IN (SELECT job_id FROM restore_preimage_tables)`),
    db.prepare(`DELETE FROM restore_preimage_rows WHERE job_id = ?`).bind(jobId),
    db.prepare(`DELETE FROM restore_preimage_tables WHERE job_id = ?`).bind(jobId),
  ]);
  const expectedStage: [string, number, number][] = [];
  const expectedChunks: { table: string; from: number; values: string }[] = [];
  for (const table of order) {
    const vals = staged.get(table)!;
    let bytes = 0;
    let chunk: string[] = []; let chunkBytes = 0; let from = 0;
    const flush = async () => {
      if (!chunk.length) return;
      const values = JSON.stringify(chunk);
      const result: any = await db.prepare(`INSERT INTO restore_stage_rows(job_id, table_name, seq, vals) SELECT ?, ?, ? + CAST(key AS INTEGER), value FROM json_each(?)`)
        .bind(jobId, table, from, values).run();
      if (result?.success === false || (typeof result?.meta?.changes === 'number' && result.meta.changes !== chunk.length)) throw new Error('RESTORE_STAGE_FAILED');
      expectedChunks.push({ table, from, values });
      from += chunk.length; chunk = []; chunkBytes = 0;
    };
    for (const v of vals) {
      const size = new TextEncoder().encode(v).length;
      bytes += size;
      if (chunk.length >= CHUNK_ROWS || chunkBytes + size > CHUNK_BYTES) await flush();
      chunk.push(v); chunkBytes += size;
    }
    await flush();
    expectedStage.push([table, vals.length, bytes]);
  }

  const stmts: D1PreparedStatement[] = [
    db.prepare(`PRAGMA defer_foreign_keys = ON`),
    db.prepare(`INSERT INTO restore_atomic_commits(job_id, payload_hash) VALUES (?, ?)`).bind(jobId, hash),
    restoreSchemaGuardStatement(db, jobId, order),
  ];
  // The staged rows must be exactly those planned above.
  stmts.push(db.prepare(`INSERT INTO restore_atomic_assertions(marker, ok) SELECT ?, CASE WHEN
      (SELECT count(*) FROM restore_stage_rows WHERE job_id = ?) = ?
      AND NOT EXISTS (SELECT 1 FROM json_each(?) e WHERE
        (SELECT count(*) FROM restore_stage_rows s WHERE s.job_id = ? AND s.table_name = json_extract(e.value, '$[0]')) != json_extract(e.value, '$[1]')
        OR (SELECT coalesce(sum(length(CAST(s.vals AS BLOB))), 0) FROM restore_stage_rows s WHERE s.job_id = ? AND s.table_name = json_extract(e.value, '$[0]')) != json_extract(e.value, '$[2]'))
      THEN 1 ELSE 0 END`).bind(`${jobId}:stage`, jobId, rows, JSON.stringify(expectedStage), jobId, jobId));
  stmts.push(db.prepare(`DELETE FROM restore_atomic_assertions WHERE marker = ?`).bind(`${jobId}:stage`));
  // Counts and lengths alone cannot detect equal-length changes or reordered
  // rows. Compare each staged value and its sequence with the original payload
  // inside the publication transaction. The global count above rejects extras.
  for (let i = 0; i < expectedChunks.length; i++) {
    const chunk = expectedChunks[i];
    const marker = `${jobId}:stage-content:${i}`;
    stmts.push(db.prepare(`INSERT INTO restore_atomic_assertions(marker, ok) SELECT ?, CASE WHEN NOT EXISTS (
      SELECT 1 FROM json_each(?) e LEFT JOIN restore_stage_rows s
        ON s.job_id = ? AND s.table_name = ? AND s.seq = ? + CAST(e.key AS INTEGER)
      WHERE s.seq IS NULL OR s.vals COLLATE BINARY != e.value COLLATE BINARY
      ) THEN 1 ELSE 0 END`).bind(marker, chunk.values, jobId, chunk.table, chunk.from));
    stmts.push(db.prepare(`DELETE FROM restore_atomic_assertions WHERE marker = ?`).bind(marker));
  }
  if (absent.length) stmts.push(...await restoreAbsentTableAssertions(db, jobId, absent));
  // Capture the current rows in this same transaction. The DDL must still be
  // the one used to plan the typed expressions and column lists.
  for (const plan of plans) {
    stmts.push(db.prepare(`INSERT INTO restore_preimage_tables(job_id, table_name, schema_sql, columns) SELECT ?, ?, sql, ? FROM sqlite_master WHERE type='table' AND name = ? AND sql = ?`)
      .bind(jobId, plan.table, JSON.stringify(plan.columns), plan.table, schema.get(plan.table)!));
    stmts.push(db.prepare(`INSERT INTO restore_preimage_rows(job_id, table_name, typed) SELECT ?, ?, ${typedRestoreRowExpression(plan.columns)} FROM "${plan.table}"`).bind(jobId, plan.table));
  }
  stmts.push(db.prepare(`INSERT INTO restore_atomic_assertions(marker, ok) SELECT ?, CASE WHEN
      (SELECT count(*) FROM restore_preimage_tables WHERE job_id = ?) = ?
      AND (SELECT count(*) FROM restore_preimage_rows WHERE job_id = ?) <= ?
      AND (SELECT coalesce(sum(length(CAST(typed AS BLOB))), 0) FROM restore_preimage_rows WHERE job_id = ?) <= ?
      THEN 1 ELSE 0 END`).bind(`${jobId}:preimage`, jobId, order.length, jobId, limits.rows, jobId, limits.bytes));
  stmts.push(db.prepare(`DELETE FROM restore_atomic_assertions WHERE marker = ?`).bind(`${jobId}:preimage`));
  if (receipt.touchedReceiptGroup && !receipt.completeReceiptGroup) stmts.push(restorePartialReceiptGuard(db, jobId));
  for (let i = order.length - 1; i >= 0; i--) stmts.push(db.prepare(`DELETE FROM "${order[i]}"`));
  for (const run of runs) {
    const values = run.keys.map((_, i) => `json_extract(vals, '$[${i}]')`).join(', ');
    stmts.push(db.prepare(`INSERT INTO "${run.table}" (${run.keys.map(k => `"${k}"`).join(', ')}) SELECT ${values} FROM restore_stage_rows WHERE job_id = ? AND table_name = ? AND seq BETWEEN ? AND ? ORDER BY seq`)
      .bind(jobId, run.table, run.from, run.to));
  }
  stmts.push(...restoreTailStatements(db, jobId, order, receipt));
  try {
    const results = await db.batch(stmts);
    assertRestoreBatchSucceeded(results, stmts.length);
  } catch (error) {
    const marker = await readMarker(db, jobId);
    if (marker?.payload_hash === hash) { await cleanupRestoreStage(db, jobId); return { rows, alreadyApplied: true }; }
    if (marker) throw new Error('RESTORE_JOB_CONFLICT', { cause: error });
    await cleanupRestoreStage(db, jobId);
    throw restoreBatchFailure(error);
  }
  await cleanupRestoreStage(db, jobId);
  return { rows, alreadyApplied: false };
}

type TypedCell = [string, string | null];

function decodeTypedCell(cell: TypedCell, lossy: { value: boolean }): unknown {
  const [type, value] = cell;
  if (type === 'null' || value === null) return null;
  if (type === 'integer') { const n = Number(value); if (Number.isSafeInteger(n)) return n; lossy.value = true; return value; }
  if (type === 'real') return Number(value);
  const bytes = new Uint8Array((value.match(/../g) || []).map(h => parseInt(h, 16)));
  if (type === 'text') {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { lossy.value = true; return new TextDecoder().decode(bytes); }
  }
  lossy.value = true;
  return value;
}

/** Read a committed staged pre-image back into restore payload form. */
export async function readStagedRestorePreimage(db: D1Database, jobId: string): Promise<{
  tables: Record<string, Record<string, unknown>[]>; d1_schema: Record<string, string>;
  d1_typed: Record<string, { columns: string[]; rows: TypedCell[][] }>; lossy_tables: string[];
}> {
  const meta = await db.prepare(`SELECT table_name, schema_sql, columns FROM restore_preimage_tables WHERE job_id = ? ORDER BY table_name`).bind(jobId).all();
  if ((meta as any).success === false || !Array.isArray(meta.results) || !meta.results.length) throw new Error('RESTORE_PREIMAGE_UNAVAILABLE');
  const tables: Record<string, Record<string, unknown>[]> = {};
  const d1_schema: Record<string, string> = {};
  const d1_typed: Record<string, { columns: string[]; rows: TypedCell[][] }> = {};
  const lossy = new Set<string>();
  for (const r of meta.results as any[]) {
    const columns = JSON.parse(String(r.columns));
    if (!Array.isArray(columns) || columns.some(c => typeof c !== 'string')) throw new Error('RESTORE_PREIMAGE_UNAVAILABLE');
    tables[r.table_name] = []; d1_schema[r.table_name] = String(r.schema_sql); d1_typed[r.table_name] = { columns, rows: [] };
  }
  let after = 0;
  for (;;) {
    const page = await db.prepare(`SELECT id, table_name, typed FROM restore_preimage_rows WHERE job_id = ? AND id > ? ORDER BY id LIMIT 2000`).bind(jobId, after).all();
    if ((page as any).success === false || !Array.isArray(page.results)) throw new Error('RESTORE_PREIMAGE_UNAVAILABLE');
    if (!page.results.length) break;
    for (const r of page.results as any[]) {
      after = Number(r.id);
      const target = d1_typed[r.table_name];
      const cells = JSON.parse(String(r.typed)) as TypedCell[];
      if (!target || !Array.isArray(cells) || cells.length !== target.columns.length) throw new Error('RESTORE_PREIMAGE_UNAVAILABLE');
      target.rows.push(cells);
      const flag = { value: false };
      tables[r.table_name].push(Object.fromEntries(target.columns.map((c, i) => [c, decodeTypedCell(cells[i], flag)])));
      if (flag.value) lossy.add(r.table_name);
    }
  }
  return { tables, d1_schema, d1_typed, lossy_tables: [...lossy] };
}

/** Delete an exported pre-image. Callers must verify the export first. */
export async function deleteStagedRestorePreimage(db: D1Database, jobId: string): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM restore_preimage_rows WHERE job_id = ?`).bind(jobId),
    db.prepare(`DELETE FROM restore_preimage_tables WHERE job_id = ?`).bind(jobId),
  ]);
}
