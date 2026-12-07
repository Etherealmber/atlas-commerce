/// <reference types="node" />
import type { DatabaseSync } from 'node:sqlite';
import { typedRestoreRowExpression } from '../../lib/typedRestoreSnapshot';

// Unit-test adapter: emulate an already-verified snapshot using the fixture DB.
// The workerd integration tests exercise the actual encrypted R2 handoff.
export function fixtureRestoreEvidence(sqlite: DatabaseSync, order: string[]) {
  const typed: Record<string, any> = {}, schema: Record<string, string> = {};
  for (const table of order) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) continue;
    const ddl = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table) as any;
    if (!ddl) continue;
    const info = sqlite.prepare('SELECT name, hidden FROM pragma_table_xinfo(?) ORDER BY cid').all(table) as any[];
    const columns = info.filter(r => r.hidden !== 1).map(r => r.name);
    const rows = sqlite.prepare(`SELECT ${typedRestoreRowExpression(columns)} AS typed FROM "${table}"`).all() as any[];
    typed[table] = { columns, rows: rows.map(row => JSON.parse(row.typed)) };
    schema[table] = ddl.sql;
  }
  return { typed, schema };
}
