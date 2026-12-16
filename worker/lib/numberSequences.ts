import { schemaOnceForDb } from './schema';

const SEQUENCE_SCHEMA_KEY = 'business_number_sequences_v1';
const SEQUENCE_IDENT = /^[a-z][a-z0-9:_-]{0,80}$/;

async function ensureNumberSequenceSchema(db: D1Database): Promise<void> {
  await schemaOnceForDb(db, SEQUENCE_SCHEMA_KEY, async () => {
    await db.prepare(`CREATE TABLE IF NOT EXISTS business_number_sequences (
      series TEXT PRIMARY KEY,
      next_value INTEGER NOT NULL CHECK (next_value >= 1),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`).run();
  });
}

/** Reserve a monotonically increasing number with one atomic SQLite statement.
 * `floor` is the lowest number allowed by current settings and existing data.
 * Concurrent callers may skip a number if a higher floor arrives, but cannot
 * receive the same number. */
export async function reserveBusinessNumber(db: D1Database, series: string, floor: number): Promise<number> {
  if (!SEQUENCE_IDENT.test(series) || !Number.isSafeInteger(floor) || floor < 1 || floor >= Number.MAX_SAFE_INTEGER) {
    throw new Error('BUSINESS_NUMBER_SEQUENCE_INVALID');
  }
  await ensureNumberSequenceSchema(db);
  const row = await db.prepare(`INSERT INTO business_number_sequences (series, next_value)
    VALUES (?, ?)
    ON CONFLICT(series) DO UPDATE SET
      next_value = MAX(business_number_sequences.next_value, excluded.next_value - 1) + 1,
      updated_at = datetime('now')
    RETURNING next_value - 1 AS reserved_number`).bind(series, floor + 1).first() as { reserved_number?: unknown } | null;
  const value = Number(row?.reserved_number);
  if (!Number.isSafeInteger(value) || value < floor || value < 1) throw new Error('BUSINESS_NUMBER_SEQUENCE_UNAVAILABLE');
  return value;
}
