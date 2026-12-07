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
