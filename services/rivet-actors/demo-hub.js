import { actor } from "rivetkit";
import { db } from "rivetkit/db";
import { DEMO_MIGRATIONS } from "./demo-migrations.js";

const IDLE_MS = 15 * 60 * 1000;
const META_TABLE = "demo_hub_meta";
const SESSION_KEY = "session";
const MAX_SQL_BYTES = 128_000;
const MAX_BATCH = 160;
const MAX_BATCH_BYTES = 1_500_000;
const FORBIDDEN_RE = /^\s*(?:begin|commit|end|rollback|savepoint|release|attach|detach|vacuum)\b/i;

function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function safeSqlError(error) {
  return String(error instanceof Error ? error.message : error || "SQL error")
    .replace(/^D1_ERROR:\s*/, "")
    .slice(0, 300);
}

function splitSqlStatements(script) {
  const out = [];
  let current = "";
  let i = 0;
  let triggerDepth = 0;
  while (i < script.length) {
    const ch = script[i];
    const next = script[i + 1];
    if (ch === "-" && next === "-") {
      const newline = script.indexOf("\n", i);
      i = newline < 0 ? script.length : newline + 1;
      current += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = script.indexOf("*/", i + 2);
      i = end < 0 ? script.length : end + 2;
      current += " ";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      const close = ch === "[" ? "]" : ch;
      let j = i + 1;
      while (j < script.length) {
        if (script[j] === close) {
          if (close !== "]" && script[j + 1] === close) { j += 2; continue; }
          break;
        }
        j++;
      }
      current += script.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(ch) && (i === 0 || !/[A-Za-z0-9_]/.test(script[i - 1]))) {
      const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(script.slice(i, i + 32))?.[0] || ch;
      const upper = word.toUpperCase();
      if (upper === "BEGIN" && /\bCREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(current)) triggerDepth++;
      else if (upper === "END" && triggerDepth > 0) triggerDepth--;
      current += word;
      i += word.length;
      continue;
    }
    if (ch === ";" && triggerDepth === 0) {
      if (current.trim()) out.push(current.trim());
      current = "";
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

function decodeSqlValue(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value && typeof value === "object" && typeof value.__b64 === "string") {
    return new Uint8Array(Buffer.from(value.__b64, "base64"));
  }
  return String(value);
}

function encodeSqlValue(value) {
  if (value instanceof ArrayBuffer) return { __b64: Buffer.from(value).toString("base64") };
  if (ArrayBuffer.isView(value)) return { __b64: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64") };
  if (typeof value === "bigint") return Number(value);
  return value;
}

async function readMeta(database) {
  const rows = await database.execute(`SELECT meta_value FROM ${META_TABLE} WHERE meta_key = ?`, SESSION_KEY);
  if (!rows.length || typeof rows[0].meta_value !== "string") return null;
  try {
    const value = JSON.parse(rows[0].meta_value);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

async function saveMeta(database, meta) {
  await database.execute(
    `INSERT INTO ${META_TABLE} (meta_key, meta_value) VALUES (?, ?) ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value`,
    SESSION_KEY,
    JSON.stringify(meta),
  );
}

async function readInternalValue(database, key) {
  const rows = await database.execute(`SELECT meta_value FROM ${META_TABLE} WHERE meta_key = ?`, key);
  return typeof rows[0]?.meta_value === "string" ? rows[0].meta_value : null;
}

async function writeInternalValue(database, key, value) {
  if (value === null) {
    await database.execute(`DELETE FROM ${META_TABLE} WHERE meta_key = ?`, key);
    return;
  }
  await database.execute(
    `INSERT INTO ${META_TABLE} (meta_key, meta_value) VALUES (?, ?) ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value`,
    key,
    value,
  );
}

async function applyMigrations(database) {
  const errors = [];
  for (const migration of DEMO_MIGRATIONS) {
    for (const statement of splitSqlStatements(migration.sql)) {
      if (FORBIDDEN_RE.test(statement)) continue;
      try {
        await database.execute(statement);
      } catch (error) {
        const message = safeSqlError(error);
        if (!/duplicate column|already exists/i.test(message) && errors.length < 5) {
          errors.push(`${migration.name}: ${message}`.slice(0, 300));
        }
      }
    }
  }
  return errors;
}

async function wipeSandbox(database) {
  const tables = await database.execute(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> ?`,
    META_TABLE,
  );
  // Keep the actor's schema and clear all rows. Replaying idempotent migrations
  // on session start handles schema evolution without dropping parent tables
  // beneath foreign-key references (which SQLite can reject even when deferred).
  await database.execute("PRAGMA defer_foreign_keys = ON");
  for (const row of tables) await database.execute(`DELETE FROM ${quoteIdentifier(row.name)}`);
}

function validActiveMeta(meta, now) {
  return !!meta && Number.isFinite(meta.started_at) && Number.isFinite(meta.expires_at) &&
    Number.isSafeInteger(meta.gen) && meta.gen > 0 && !meta.wiped && now < meta.expires_at && now >= meta.started_at - 60_000;
}

function publicMeta(meta) {
  if (!meta) return null;
  return {
    gen: meta.gen,
    started_at: meta.started_at,
    expires_at: meta.expires_at,
    idle_minutes: IDLE_MS / 60_000,
    seeded: !!meta.seeded,
    wiped: !!meta.wiped,
  };
}

async function ensureExpirySchedule(c, meta) {
  if (!meta || meta.wiped) return;
  if (meta.expiry_event_id) {
    try {
      if (await c.schedule.get(meta.expiry_event_id)) return;
    } catch { /* retry by scheduling the current deadline */ }
  }
  const eventId = await c.schedule.at(meta.expires_at, "expireSandbox", meta.gen);
  await c.db.transaction(async (tx) => {
    const latest = await readMeta(tx);
    if (!latest || latest.gen !== meta.gen || latest.wiped) {
      await c.schedule.cancel(eventId);
      return;
    }
    if (latest.expiry_event_id && latest.expiry_event_id !== meta.expiry_event_id) {
      await c.schedule.cancel(eventId);
      return;
    }
    await saveMeta(tx, { ...latest, expiry_event_id: eventId });
  }, { name: "demo-expiry-schedule", timeout: 5_000 });
}

async function scalar(database, sql) {
  const rows = await database.execute(sql);
  return Number(rows[0]?.value ?? 0) || 0;
}

async function runStatement(database, statement) {
  if (!statement || typeof statement.sql !== "string" || statement.sql.length > MAX_SQL_BYTES) {
    throw new Error("Invalid demo SQL statement");
  }
  const params = Array.isArray(statement.params) ? statement.params.map(decodeSqlValue) : [];
  const startedAt = Date.now();
  const before = await scalar(database, "SELECT total_changes() AS value");
  const rows = await database.execute(statement.sql, ...params);
  const changes = Math.max(0, (await scalar(database, "SELECT total_changes() AS value")) - before);
  const lastRowId = changes ? await scalar(database, "SELECT last_insert_rowid() AS value") : 0;
  const columns = rows.length ? Object.keys(rows[0]) : [];
  return {
    columns,
    rows: rows.map((row) => columns.map((column) => encodeSqlValue(row[column]))),
    meta: {
      changes,
      last_row_id: lastRowId,
      rows_read: rows.length,
      rows_written: changes,
      duration: Date.now() - startedAt,
      changed_db: changes > 0,
      size_after: 0,
      served_by: "atlas-demo",
    },
  };
}

function activeForGeneration(meta, generation, now) {
  return validActiveMeta(meta, now) && Number.isSafeInteger(generation) && meta.gen === generation;
}

async function runActiveOperation(c, generation, name, operation) {
  const expiresAt = await c.db.transaction(async (tx) => {
    const meta = await readMeta(tx);
    const now = Date.now();
    if (!activeForGeneration(meta, generation, now)) return null;
    const next = { ...meta, expires_at: now + IDLE_MS };
    await saveMeta(tx, next);
    return next.expires_at;
  }, { timeout: 5_000, name: `${name}-touch` });
  if (expiresAt === null) return { ok: false, expired: true };
  try {
    const result = await c.db.transaction(async (tx) => {
      const meta = await readMeta(tx);
      if (!activeForGeneration(meta, generation, Date.now())) throw new Error("DEMO_EXPIRED");
      return await operation(tx);
    }, { timeout: 30_000, name });
    return { ok: true, ...result, expires_at: expiresAt };
  } catch (error) {
    if (error instanceof Error && error.message === "DEMO_EXPIRED") return { ok: false, expired: true };
    return { ok: false, error: safeSqlError(error), expires_at: expiresAt };
  }
}

export const demoHubActions = {
  health: async () => ({ ok: true }),

  status: async (c) => {
    const meta = await readMeta(c.db);
    return { ok: true, meta: publicMeta(meta), now: Date.now() };
  },

  session: async (c) => {
    const result = await c.db.transaction(async (tx) => {
      const now = Date.now();
      const meta = await readMeta(tx);
      if (validActiveMeta(meta, now)) {
        const refreshed = { ...meta, expires_at: now + IDLE_MS };
        await saveMeta(tx, refreshed);
        return { state: "active", meta: refreshed, migration_errors: [] };
      }
      await wipeSandbox(tx);
      const migrationErrors = await applyMigrations(tx);
      const fresh = {
        started_at: now,
        expires_at: now + IDLE_MS,
        gen: (Number.isSafeInteger(meta?.gen) && meta.gen > 0 ? meta.gen : 0) + 1,
        seeded: false,
      };
      await saveMeta(tx, fresh);
      return { state: "new", meta: fresh, migration_errors: migrationErrors };
    }, { timeout: 60_000, name: "demo-session" });
    await ensureExpirySchedule(c, result.meta);
    return { ok: true, state: result.state, migration_errors: result.migration_errors.slice(0, 5), ...publicMeta(result.meta) };
  },

  seeded: async (c, input) => c.db.transaction(async (tx) => {
    const meta = await readMeta(tx);
    if (!activeForGeneration(meta, Number(input?.generation), Date.now())) return { ok: false, expired: true };
    const updated = { ...meta, seeded: true };
    await saveMeta(tx, updated);
    return { ok: true, expires_at: updated.expires_at };
  }, { name: "demo-seeded", timeout: 5_000 }),

  touch: async (c, input) => c.db.transaction(async (tx) => {
    const now = Date.now();
    const generation = Number(input?.generation);
    const meta = await readMeta(tx);
    if (!activeForGeneration(meta, generation, now)) return { ok: false, expired: true };
    const expiresAt = now + IDLE_MS;
    await saveMeta(tx, { ...meta, expires_at: expiresAt });
    return { ok: true, expires_at: expiresAt, server_now: now };
  }, { name: "demo-touch", timeout: 5_000 }),

  query: async (c, input) => runActiveOperation(
    c,
    Number(input?.generation),
    "demo-query",
    async (tx) => ({ result: await runStatement(tx, input?.statement) }),
  ),

  batch: async (c, input) => runActiveOperation(c, Number(input?.generation), "demo-batch", async (tx) => {
    const statements = Array.isArray(input?.statements) ? input.statements : [];
    if (statements.length > MAX_BATCH || Buffer.byteLength(JSON.stringify(statements)) > MAX_BATCH_BYTES) {
      throw new Error("Demo SQL batch too large");
    }
    const results = [];
    for (const statement of statements) results.push(await runStatement(tx, statement));
    return { results };
  }),

  exec: async (c, input) => runActiveOperation(c, Number(input?.generation), "demo-exec", async (tx) => {
    if (typeof input?.sql !== "string" || Buffer.byteLength(input.sql) > MAX_BATCH_BYTES) throw new Error("Demo SQL script too large");
    let count = 0;
    for (const statement of splitSqlStatements(input.sql)) {
      if (FORBIDDEN_RE.test(statement)) continue;
      await tx.execute(statement);
      count++;
    }
    return { count };
  }),

  ipQuota: async (c, input) => c.db.transaction(async (tx) => {
    const requestedMax = Number(input?.max);
    const max = Math.max(1, Number.isSafeInteger(requestedMax) ? requestedMax : 8);
    const day = new Date().toISOString().slice(0, 10);
    const raw = await readInternalValue(tx, "ip_quota");
    let record = null;
    try { record = raw ? JSON.parse(raw) : null; } catch { record = null; }
    const count = record?.day === day && Number.isSafeInteger(record?.count) ? record.count : 0;
    if (count >= max) return { ok: false, count };
    const next = count + 1;
    await writeInternalValue(tx, "ip_quota", JSON.stringify({ day, count: next }));
    return { ok: true, count: next };
  }, { name: "demo-ip-quota", timeout: 5_000 }),

  getLegacyCleanupCursor: async (c) => ({ cursor: await readInternalValue(c.db, "legacy_r2_cursor") }),

  setLegacyCleanupCursor: async (c, input) => {
    const cursor = input?.cursor;
    if (cursor !== null && (typeof cursor !== "string" || cursor.length > 2_048)) return { ok: false };
    await writeInternalValue(c.db, "legacy_r2_cursor", cursor);
    return { ok: true };
  },

  expireSandbox: async (c, generation) => {
    const result = await c.db.transaction(async (tx) => {
      const meta = await readMeta(tx);
      if (!meta || meta.gen !== Number(generation) || meta.wiped) return { done: true };
      if (Date.now() < meta.expires_at) return { done: false, meta };
      await wipeSandbox(tx);
      await saveMeta(tx, { ...meta, wiped: true, seeded: false, expiry_event_id: null });
      return { done: true };
    }, { timeout: 60_000, name: "demo-expire" });

    if (result.done) return { ok: true, wiped: !!result.wiped };
    const eventId = await c.schedule.at(result.meta.expires_at, "expireSandbox", result.meta.gen);
    await c.db.transaction(async (tx) => {
      const latest = await readMeta(tx);
      if (latest?.gen === result.meta.gen && !latest.wiped) await saveMeta(tx, { ...latest, expiry_event_id: eventId });
      else await c.schedule.cancel(eventId);
    }, { name: "demo-expiry-reschedule", timeout: 5_000 });
    return { ok: true, rescheduled: true };
  },
};

export const demoHub = actor({
  db: db({
    onMigrate: async (database) => {
      await database.execute(`CREATE TABLE IF NOT EXISTS ${META_TABLE} (meta_key TEXT PRIMARY KEY, meta_value TEXT NOT NULL)`);
    },
  }),
  onCreate: async (c) => { await c.db.execute("PRAGMA foreign_keys = ON"); },
  onWake: async (c) => { await c.db.execute("PRAGMA foreign_keys = ON"); },
  actions: demoHubActions,
});
