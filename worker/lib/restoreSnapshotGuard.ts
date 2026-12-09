import { typedRestoreRowExpression, validTypedRestoreRow, type TypedRestoreTable } from './typedRestoreSnapshot';
/** Build fail-closed, transactional comparisons for the selected D1 tables.
 * The captured rows must be from the same verified pre-restore snapshot.
 * D1 executes these assertions in the replacement transaction, so selected
 * table edits before the transaction begins make the transaction roll back.
 * The caller must obtain both rows and schema in the same verified snapshot.
 * This is not a fence for unselected tables, R2, or external systems. */
const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export async function restoreSnapshotAssertions(
  db: D1Database, jobId: string, order: string[], expected: { tables: Record<string, unknown>; schema: Record<string, string> },
): Promise<D1PreparedStatement[]> {
  if (!expected || !expected.tables || !expected.schema || order.some(t => !Array.isArray(expected.tables[t]))) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
  const rows = order.reduce((total, table) => total + (expected.tables[table] as unknown[]).length, 0);
  if (rows > 5000 || new TextEncoder().encode(JSON.stringify(expected)).length > 8 * 1024 * 1024) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
  const statements: D1PreparedStatement[] = [];
  for (const table of order) {
    if (!IDENT.test(table) || !Array.isArray(expected.tables?.[table]) || typeof expected.schema?.[table] !== 'string' || !expected.schema[table]) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
    const info = await db.prepare(`PRAGMA table_info("${table}")`).all();
    if ((info as { success: boolean }).success === false || !Array.isArray(info.results)) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
    const columns = info.results.map((row: any) => String(row.name));
    if (!columns.length || columns.length > 100 || columns.some(c => !IDENT.test(c))) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
    const capturedRows = expected.tables[table] as unknown[];
    for (const row of capturedRows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
      const obj = row as Record<string, unknown>;
      if (Object.keys(obj).length !== columns.length || columns.some(c => !Object.hasOwn(obj, c)) || columns.some(c => {
        const v = obj[c];
        return v !== null && typeof v !== 'string' && (typeof v !== 'number' || !Number.isFinite(v));
      })) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
    }
    // GROUP BY with a count compares multisets rather than sets, including
    // duplicate rows and NULLs. Override declared NOCASE collations: a text
    // change in a NOCASE column must still be detected.
    const live = columns.map(c => `"${c}" COLLATE BINARY`);
    const captured = columns.map(c => `json_extract(value, '$.${c}') COLLATE BINARY`);
    const liveSet = `SELECT ${live.join(',')}, count(*) FROM "${table}" GROUP BY ${live.join(',')}`;
    const capturedSet = `SELECT ${captured.join(',')}, count(*) FROM json_each(?) GROUP BY ${captured.join(',')}`;
    const data = JSON.stringify(capturedRows);
    const marker = `${jobId}:snapshot:${table}`;
    statements.push(db.prepare(`INSERT INTO restore_atomic_assertions(marker, ok) SELECT ?, CASE WHEN
      EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? AND sql = ?) AND
      NOT EXISTS (SELECT * FROM (${liveSet} EXCEPT ${capturedSet})) AND
      NOT EXISTS (SELECT * FROM (${capturedSet} EXCEPT ${liveSet})) THEN 1 ELSE 0 END`).bind(marker, table, expected.schema[table], data, data));
    statements.push(db.prepare('DELETE FROM restore_atomic_assertions WHERE marker = ?').bind(marker));
  }
  return statements;
}

/** Advisory diagnosis before a restore starts. The transactional guard below
 * remains authoritative against inserts or schema changes after this read. */
export async function diagnoseNonemptyOmittedTables(db: D1Database, absent: string[]): Promise<void> {
  if (absent.some(t => !IDENT.test(t))) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
  const found = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN (SELECT value FROM json_each(?))").bind(JSON.stringify(absent)).all();
  if ((found as { success: boolean }).success === false || !Array.isArray(found.results)) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
  for (const row of found.results as { name: string }[]) {
    if (!absent.includes(row.name) || !IDENT.test(row.name)) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
    const result = await db.prepare(`SELECT 1 AS present FROM "${row.name}" LIMIT 1`).all();
    if ((result as { success: boolean }).success === false || !Array.isArray(result.results)) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
    if (result.results.length) throw new Error('RESTORE_OMITTED_TABLE_NOT_EMPTY');
  }
}

/** Tables absent from an old snapshot may exist now, but only an empty table
 * can be left untouched. Check the schema and emptiness in the publication
 * transaction, so a concurrent insert still rejects the entire restore. */
export async function restoreAbsentTableAssertions(db: D1Database, jobId: string, absent: string[]): Promise<D1PreparedStatement[]> {
  const rows = await db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name IN (SELECT value FROM json_each(?))").bind(JSON.stringify(absent)).all();
  if ((rows as { success: boolean }).success === false || !Array.isArray(rows.results)) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
  const found = new Map(rows.results.map((row: any) => [String(row.name), row.sql]));
  const statements: D1PreparedStatement[] = [];
  for (const table of absent) {
    if (!IDENT.test(table)) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
    const schema = found.get(table);
    const marker = `${jobId}:absent:${table}`;
    if (schema !== undefined) {
      if (typeof schema !== 'string' || !schema) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
      statements.push(db.prepare(`INSERT INTO restore_atomic_assertions(marker, ok) SELECT ?, CASE WHEN EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name=? AND sql=?) AND NOT EXISTS (SELECT 1 FROM "${table}") THEN 1 ELSE 0 END`).bind(marker, table, schema));
    } else {
      statements.push(db.prepare(`INSERT INTO restore_atomic_assertions(marker, ok) SELECT ?, CASE WHEN NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name=?) THEN 1 ELSE 0 END`).bind(marker, table));
    }
    statements.push(db.prepare('DELETE FROM restore_atomic_assertions WHERE marker = ?').bind(marker));
  }
  return statements;
}

/** Prototype comparison for typed evidence captured alongside the safety copy.
 * The caller must authenticate it and supply the exact captured schema. */
export async function restoreTypedSnapshotAssertions(
  db: D1Database, jobId: string, order: string[], expected: { typed: Record<string, TypedRestoreTable>; schema: Record<string, string>; absent?: string[] },
): Promise<D1PreparedStatement[]> {
  if (!expected || !expected.typed || !expected.schema || order.some(t => !Array.isArray(expected.typed[t]?.rows))) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
  const total = order.reduce((n, t) => n + expected.typed[t].rows.length, 0);
  if (total > 5000 || new TextEncoder().encode(JSON.stringify(expected)).length > 8 * 1024 * 1024) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
  const stmts: D1PreparedStatement[] = [];
  const absent = expected.absent || [];
  if (!Array.isArray(absent) || absent.length > 100 || new Set(absent).size !== absent.length || absent.some(t => typeof t !== 'string' || !IDENT.test(t) || order.includes(t))) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
  if (absent.length) stmts.push(...await restoreAbsentTableAssertions(db, jobId, absent));
  for (const table of order) {
    const snapshot = expected.typed[table];
    if (!IDENT.test(table) || typeof expected.schema[table] !== 'string' || !expected.schema[table] || !Array.isArray(snapshot.columns) || snapshot.columns.some(c => typeof c !== 'string') || snapshot.rows.some(row => !validTypedRestoreRow(row, snapshot.columns.length))) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
    const expression = typedRestoreRowExpression(snapshot.columns);
    const info = await db.prepare('SELECT name, hidden FROM pragma_table_xinfo(?) ORDER BY cid').bind(table).all();
    if ((info as { success: boolean }).success === false || !Array.isArray(info.results) || info.results.some((r: any) => typeof r?.name !== 'string' || !Number.isInteger(r.hidden) || r.hidden < 0 || r.hidden > 3)) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
    const names = info.results.filter((r: any) => r.hidden !== 1).map((r: any) => r.name);
    if (JSON.stringify(names) !== JSON.stringify(snapshot.columns)) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');
    const live = `SELECT typed COLLATE BINARY, count(*) FROM (SELECT ${expression} AS typed FROM "${table}") GROUP BY typed COLLATE BINARY`;
    const captured = `SELECT json(value) COLLATE BINARY, count(*) FROM json_each(?) GROUP BY json(value) COLLATE BINARY`;
    const marker = `${jobId}:typed:${table}`; const data = JSON.stringify(snapshot.rows);
    stmts.push(db.prepare(`INSERT INTO restore_atomic_assertions(marker, ok) SELECT ?, CASE WHEN
      EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name=? AND sql=?) AND
      NOT EXISTS (SELECT * FROM (${live} EXCEPT ${captured})) AND
      NOT EXISTS (SELECT * FROM (${captured} EXCEPT ${live})) THEN 1 ELSE 0 END`).bind(marker, table, expected.schema[table], data, data));
    stmts.push(db.prepare('DELETE FROM restore_atomic_assertions WHERE marker = ?').bind(marker));
  }
  return stmts;
}
