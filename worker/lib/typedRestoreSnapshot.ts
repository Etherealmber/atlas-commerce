/** Canonical, typed SQLite values for a future restore comparison. These rows
 * must be collected in the same D1 batch as the safety snapshot and schema.
 * No JavaScript numeric conversion is used for integers or reals. */
const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const XINFO = `SELECT name, hidden FROM pragma_table_xinfo(?) ORDER BY cid`;

type Plan = { table: string; columns: string[]; xinfo: { name: string; hidden: number }[] };

function readXinfo(rows: any[]): { name: string; hidden: number }[] {
  return rows.map(row => {
    if (typeof row?.name !== 'string' || !IDENT.test(row.name) || !Number.isInteger(row.hidden) || row.hidden < 0 || row.hidden > 3) throw new Error('Backup typed schema invalid');
    return { name: row.name, hidden: row.hidden };
  });
}

export async function planTypedRestoreSnapshot(db: D1Database, names: string[]): Promise<Plan[]> {
  if (!names.length) return [];
  if (names.some(name => !IDENT.test(name))) throw new Error('Backup typed schema invalid');
  const results = await db.batch(names.map(name => db.prepare(XINFO).bind(name)));
  if (!Array.isArray(results) || results.length !== names.length) throw new Error('Backup typed schema unavailable');
  return results.map((result: any, i) => {
    if (result?.success === false || !Array.isArray(result?.results)) throw new Error('Backup typed schema unavailable');
    const xinfo = readXinfo(result.results);
    const columns = xinfo.filter(row => row.hidden !== 1).map(row => row.name);
    if (!columns.length || columns.length > 100 || new Set(columns).size !== columns.length) throw new Error('Backup typed schema invalid');
    return { table: names[i], columns, xinfo };
  });
}

export type TypedRestoreTable = { columns: string[]; rows: [string, string | null][][] };

export function typedRestoreRowExpression(columns: string[]): string {
  if (!columns.length || columns.length > 100 || new Set(columns).size !== columns.length || columns.some(name => !IDENT.test(name))) throw new Error('Backup typed schema invalid');
  const cells = columns.map(name => {
    const c = `"${name}"`;
    // Encode values within SQLite before D1 converts them into JS numbers.
    return `json_array(typeof(${c}), CASE typeof(${c}) WHEN 'integer' THEN CAST(${c} AS TEXT) WHEN 'real' THEN printf('%!.26g', ${c}) WHEN 'text' THEN hex(CAST(${c} AS BLOB)) WHEN 'blob' THEN hex(${c}) ELSE NULL END)`;
  });
  return `json_array(${cells.join(',')})`;
}

export function validTypedRestoreRow(cells: unknown, columnCount: number): cells is [string, string | null][] {
  return Array.isArray(cells) && cells.length === columnCount && !cells.some((cell: unknown) => {
    if (!Array.isArray(cell) || cell.length !== 2) return true;
    const [type, value] = cell;
    if (type === 'null') return value !== null;
    if (type === 'integer') return typeof value !== 'string' || !/^-?\d+$/.test(value);
    if (type === 'real') return typeof value !== 'string' || !/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value);
    if (type === 'text' || type === 'blob') return typeof value !== 'string' || !/^(?:[0-9A-F]{2})*$/.test(value);
    return true;
  });
}

export function typedRestoreStatements(db: D1Database, plans: Plan[], limit: number): D1PreparedStatement[] {
  return plans.flatMap(({ table, columns }) => [
    db.prepare(`SELECT ${typedRestoreRowExpression(columns)} AS typed FROM "${table}" LIMIT ${limit}`),
    db.prepare(XINFO).bind(table),
  ]);
}

export function readTypedRestoreResults(plans: Plan[], results: any[], expectedCounts: Map<string, any[]>): Record<string, { columns: string[]; rows: [string, string | null][][] }> {
  if (results.length !== plans.length * 2) throw new Error('Backup typed snapshot incomplete');
  const evidence: Record<string, { columns: string[]; rows: [string, string | null][][] }> = {};
  for (let i = 0; i < plans.length; i++) {
    const { table, columns, xinfo } = plans[i];
    const typed = results[i * 2]; const schema = results[i * 2 + 1];
    if (typed?.success === false || schema?.success === false || !Array.isArray(typed?.results) || !Array.isArray(schema?.results)) throw new Error('Backup typed snapshot incomplete');
    const current = readXinfo(schema.results);
    if (JSON.stringify(current) !== JSON.stringify(xinfo) || typed.results.length !== expectedCounts.get(table)?.length) throw new Error('Backup typed schema changed');
    const rows = typed.results.map((r: any) => {
      let cells: unknown;
      try { cells = JSON.parse(r?.typed); } catch { throw new Error('Backup typed snapshot invalid'); }
      if (!validTypedRestoreRow(cells, columns.length)) throw new Error('Backup typed snapshot invalid');
      return cells as [string, string | null][];
    });
    evidence[table] = { columns, rows };
  }
  return evidence;
}
