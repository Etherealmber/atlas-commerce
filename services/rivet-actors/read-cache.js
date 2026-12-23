import { actor } from "rivetkit";
import { db } from "rivetkit/db";

const TABLE = "atlas_read_cache_entries";
const MAX_KEY_LENGTH = 512;
export const READ_CACHE_MAX_VALUE_LENGTH = 200_000;
export const READ_CACHE_MAX_ENTRIES = 1200;
const EVICT_TO = 1000;

function validKey(key) {
  return (
    typeof key === "string" &&
    key.length > 0 &&
    key.length <= MAX_KEY_LENGTH &&
    !/[\u0000-\u001f]/.test(key)
  );
}

function validValue(value) {
  return typeof value === "string" && value.length <= READ_CACHE_MAX_VALUE_LENGTH;
}

function validTtl(ttl) {
  return Number.isSafeInteger(ttl) && ttl >= 1 && ttl <= 86400;
}

function validNow(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : Date.now();
}

async function pruneExpired(database, now) {
  await database.execute(`DELETE FROM ${TABLE} WHERE expires_at <= ?`, now);
}

async function evictOverflow(database) {
  const rows = await database.execute(`SELECT COUNT(*) AS n FROM ${TABLE}`);
  const count = Number(rows[0]?.n || 0);
  if (count <= READ_CACHE_MAX_ENTRIES) return;
  const removeCount = Math.max(1, count - EVICT_TO);
  await database.execute(
    `DELETE FROM ${TABLE} WHERE cache_key IN (
      SELECT cache_key FROM ${TABLE}
      ORDER BY updated_at ASC, cache_key ASC
      LIMIT ${removeCount}
    )`,
  );
}

export async function migrateReadCacheDb(database) {
  await database.execute(
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
      cache_key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
  );
  await database.execute(
    `CREATE INDEX IF NOT EXISTS atlas_read_cache_expiry ON ${TABLE} (expires_at)`,
  );
}

export const readCacheActions = {
  health: async () => ({ ok: true, schema: 1 }),

  get: async (c, input) => {
    const key = input?.key;
    const now = validNow(input?.now);
    if (!validKey(key)) return { hit: false, code: "INVALID_KEY" };
    const rows = await c.db.execute(
      `SELECT value, expires_at FROM ${TABLE} WHERE cache_key = ?`,
      key,
    );
    const row = rows[0];
    if (!row) return { hit: false };
    if (Number(row.expires_at) <= now) {
      await c.db.execute(`DELETE FROM ${TABLE} WHERE cache_key = ? AND expires_at <= ?`, key, now);
      return { hit: false };
    }
    return { hit: true, value: String(row.value) };
  },

  set: async (c, input) => {
    const key = input?.key;
    const value = input?.value;
    const ttl = input?.ttl_seconds;
    const now = validNow(input?.now);
    if (!validKey(key) || !validValue(value) || !validTtl(ttl)) {
      return { ok: false, code: "INVALID_INPUT" };
    }
    const expiresAt = now + ttl * 1000;
    await c.db.transaction(async (tx) => {
      await pruneExpired(tx, now);
      await tx.execute(
        `INSERT INTO ${TABLE} (cache_key, value, expires_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           value = excluded.value,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`,
        key,
        value,
        expiresAt,
        now,
      );
      await evictOverflow(tx);
    }, { timeout: 5_000, name: "read-cache-set" });
    return { ok: true };
  },
};

export const readCache = actor({
  db: db({ onMigrate: migrateReadCacheDb }),
  actions: readCacheActions,
});
