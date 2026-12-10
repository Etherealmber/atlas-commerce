import { actor } from "rivetkit";
import { db } from "rivetkit/db";

const MAX_BATCH = 25;
const MAX_BYTES = 100_000;
const MAX_ENQUEUE_BATCH_BYTES = 4_000_000;
const ITEM_PATH = /^(?:api|audit)-journal\/v1\/\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f-]{36}\.journal$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const FAILURE_REASONS = new Set([
  "configuration",
  "credentials",
  "schema",
  "event_or_schema",
  "rate_limit",
  "decrypt",
  "service",
]);

function validateBatch(payload) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.items)) {
    return { ok: false, code: "invalid_input" };
  }
  if (payload.items.length < 1 || payload.items.length > MAX_BATCH) {
    return { ok: false, code: "invalid_input" };
  }

  let encodedBytes = 0;
  const items = new Map();
  for (const raw of payload.items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, code: "invalid_input" };
    }
    const { path, ciphertext, destination } = raw;
    if (
      typeof path !== "string" ||
      !ITEM_PATH.test(path) ||
      typeof ciphertext !== "string" ||
      ciphertext.length > 140_000 ||
      !BASE64.test(ciphertext) ||
      (destination !== undefined && destination !== "r2" && destination !== "supabase")
    ) {
      return { ok: false, code: "invalid_input" };
    }

    encodedBytes += ciphertext.length;
    if (encodedBytes > MAX_ENQUEUE_BATCH_BYTES) {
      return { ok: false, code: "payload_too_large" };
    }

    let bytes;
    try {
      const binary = atob(ciphertext);
      bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    } catch {
      return { ok: false, code: "invalid_input" };
    }
    if (
      bytes.length < 32 ||
      bytes.length > MAX_BYTES ||
      String.fromCharCode(...bytes.subarray(0, 4)) !== "AJR1"
    ) {
      return { ok: false, code: "invalid_input" };
    }

    const item = {
      path,
      ciphertext,
      destination: destination === "supabase" ? "supabase" : "r2",
    };
    const previous = items.get(path);
    if (previous) {
      if (previous.ciphertext !== item.ciphertext || previous.destination !== item.destination) {
        return { ok: false, code: "conflict" };
      }
      continue;
    }
    items.set(path, item);
  }

  return { ok: true, items: [...items.values()] };
}

function placeholders(count, width = 1) {
  return Array.from({ length: count }, () => `(${Array.from({ length: width }, () => "?").join(", ")})`).join(", ");
}

function validPaths(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.paths)) return null;
  if (value.paths.length < 1 || value.paths.length > MAX_BATCH) return null;
  if (value.paths.some((path) => typeof path !== "string" || !ITEM_PATH.test(path))) return null;
  return [...new Set(value.paths)];
}

export const journalBuffer = actor({
  db: db({
    onMigrate: async (database) => {
      await database.execute(
        "CREATE TABLE IF NOT EXISTS atlas_journal_pending (event_key TEXT PRIMARY KEY, ciphertext TEXT NOT NULL, destination TEXT NOT NULL CHECK (destination IN ('r2', 'supabase')), created_at TEXT NOT NULL)",
      );
      await database.execute(
        "CREATE INDEX IF NOT EXISTS atlas_journal_pending_created ON atlas_journal_pending (created_at, event_key)",
      );
      await database.execute(
        "CREATE TABLE IF NOT EXISTS atlas_journal_meta (meta_key TEXT PRIMARY KEY, meta_value TEXT NOT NULL)",
      );
    },
  }),
  actions: {
    /** Store encrypted envelopes only. The Worker remains the decryptor and sink client. */
    enqueueBatch: async (c, payload) => {
      const validated = validateBatch(payload);
      if (!validated.ok) return { accepted: false, code: validated.code };

      const { items } = validated;
      return c.db.transaction(async (tx) => {
        const keys = items.map((item) => item.path);
        const existing = await tx.execute(
          `SELECT event_key, ciphertext, destination FROM atlas_journal_pending WHERE event_key IN (${keys.map(() => "?").join(", ")})`,
          ...keys,
        );
        const existingByKey = new Map(existing.map((row) => [row.event_key, row]));
        for (const item of items) {
          const row = existingByKey.get(item.path);
          if (row && (row.ciphertext !== item.ciphertext || row.destination !== item.destination)) {
            return { accepted: false, code: "conflict" };
          }
        }

        const insertedAt = new Date().toISOString();
        await tx.execute(
          `INSERT INTO atlas_journal_pending (event_key, ciphertext, destination, created_at) VALUES ${placeholders(items.length, 4)} ON CONFLICT(event_key) DO NOTHING`,
          ...items.flatMap((item) => [item.path, item.ciphertext, item.destination, insertedAt]),
        );
        return { accepted: true, accepted_count: items.length };
      }, { timeout: 5_000, name: "journal-buffer-enqueue" });
    },

    /** Cursor-based reads allow a Worker cron consumer to make progress past failed events. */
    nextBatch: async (c, options = {}) => {
      const requested = options && typeof options === "object" ? options.limit : undefined;
      const limit = requested === undefined ? MAX_BATCH : requested;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_BATCH) {
        return { items: [], code: "invalid_limit" };
      }

      return c.db.transaction(async (tx) => {
        const cursorRows = await tx.execute(
          "SELECT meta_value FROM atlas_journal_meta WHERE meta_key = 'drain_cursor'",
        );
        const cursor = cursorRows[0]?.meta_value;
        let selected = await tx.execute(
          `SELECT event_key, ciphertext, destination, created_at FROM atlas_journal_pending ${cursor ? "WHERE event_key > ?" : ""} ORDER BY event_key LIMIT ?`,
          ...(cursor ? [cursor, limit] : [limit]),
        );
        if (!selected.length && cursor) {
          await tx.execute("DELETE FROM atlas_journal_meta WHERE meta_key = 'drain_cursor'");
          selected = await tx.execute(
            "SELECT event_key, ciphertext, destination, created_at FROM atlas_journal_pending ORDER BY event_key LIMIT ?",
            limit,
          );
        }

        if (selected.length) {
          const lastKey = selected[selected.length - 1].event_key;
          await tx.execute(
            "INSERT INTO atlas_journal_meta (meta_key, meta_value) VALUES ('drain_cursor', ?) ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value",
            lastKey,
          );
        }
        return {
          items: selected.map((row) => ({
            path: row.event_key,
            ciphertext: row.ciphertext,
            destination: row.destination,
            created_at: row.created_at,
          })),
        };
      }, { timeout: 5_000, name: "journal-buffer-next-batch" });
    },

    /** Acknowledge only after the downstream sink confirms stable event keys. */
    acknowledge: async (c, payload) => {
      const paths = validPaths(payload);
      if (!paths) return { acknowledged: false, code: "invalid_input" };

      return c.db.transaction(async (tx) => {
        await tx.execute(
          `DELETE FROM atlas_journal_pending WHERE event_key IN (${paths.map(() => "?").join(", ")})`,
          ...paths,
        );
        const changes = await tx.execute("SELECT changes() AS removed_count");
        const pendingRows = await tx.execute(
          "SELECT COUNT(*) AS pending_count FROM atlas_journal_pending",
        );
        const pendingCount = Number(pendingRows[0]?.pending_count ?? 0);
        if (pendingCount === 0) {
          await tx.execute(
            "DELETE FROM atlas_journal_meta WHERE meta_key IN ('drain_cursor', 'last_failure')",
          );
        }
        return {
          acknowledged: true,
          removed_count: Number(changes[0]?.removed_count ?? 0),
          pending_count: pendingCount,
        };
      }, { timeout: 5_000, name: "journal-buffer-acknowledge" });
    },

    status: async (c) => {
      const pending = await c.db.execute(
        "SELECT COUNT(*) AS pending_count, MIN(created_at) AS oldest_pending FROM atlas_journal_pending",
      );
      const failure = await c.db.execute(
        "SELECT meta_value FROM atlas_journal_meta WHERE meta_key = 'last_failure'",
      );
      let lastFailure = null;
      if (failure[0]?.meta_value) {
        try {
          lastFailure = JSON.parse(failure[0].meta_value);
        } catch {
          lastFailure = { reason: "unknown", at: null };
        }
      }
      return {
        pending_count: Number(pending[0]?.pending_count ?? 0),
        oldest_pending: pending[0]?.oldest_pending ?? null,
        last_failure: lastFailure,
      };
    },

    /** Store a category only; never persist upstream response text or credentials. */
    recordFailure: async (c, payload) => {
      const reason = payload && typeof payload === "object" ? payload.reason : undefined;
      if (typeof reason !== "string" || !FAILURE_REASONS.has(reason)) {
        return { recorded: false, code: "invalid_reason" };
      }
      const value = JSON.stringify({ reason, at: new Date().toISOString() });
      await c.db.execute(
        "INSERT INTO atlas_journal_meta (meta_key, meta_value) VALUES ('last_failure', ?) ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value",
        value,
      );
      return { recorded: true };
    },
  },
});
