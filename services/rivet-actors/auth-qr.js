import { actor } from "rivetkit";
import { db } from "rivetkit/db";

const TABLE = "atlas_auth_qr_sessions";
const TERMINAL = new Set(["consumed", "denied", "expired"]);
const TOKEN_RE = /^(?:[a-f0-9]{48}|[a-f0-9]{64})$/;
const MAX_TTL_MS = 15 * 60 * 1000;
const EXCHANGE_RESERVATION_GRACE_MS = 30 * 1000;
const RETAIN_AFTER_EXPIRY_MS = 60 * 60 * 1000;

function validToken(token) {
  return typeof token === "string" && TOKEN_RE.test(token);
}

function validText(value, max, allowEmpty = false) {
  return typeof value === "string" && value.length <= max && (allowEmpty || value.length > 0);
}

function validNow(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : Date.now();
}

function publicSession(row) {
  if (!row) return null;
  return {
    token: row.token,
    username: row.username,
    role: row.role,
    created_by: row.created_by,
    status: row.status,
    claim_fingerprint: row.claim_fingerprint || "",
    claim_ua: row.claim_ua || "",
    claim_ip: row.claim_ip || "",
    expires_at: Number(row.expires_at),
    consumed_at: row.consumed_at === null || row.consumed_at === undefined ? null : Number(row.consumed_at),
    created_at: Number(row.created_at),
    request_id: row.request_id || null,
  };
}

function hasExchangeReservation(row, now) {
  return row?.exchange_reserved_at !== null && row?.exchange_reserved_at !== undefined &&
    now <= Number(row.expires_at) + EXCHANGE_RESERVATION_GRACE_MS;
}

async function readSession(tx, token, now) {
  const rows = await tx.execute(`SELECT * FROM ${TABLE} WHERE token = ?`, token);
  const row = rows[0] || null;
  if (!row) return null;
  if (!TERMINAL.has(String(row.status)) && now >= Number(row.expires_at) && !hasExchangeReservation(row, now)) {
    await tx.execute(`UPDATE ${TABLE} SET status = 'expired', exchange_reserved_at = NULL WHERE token = ? AND status = ?`, token, row.status);
    row.status = "expired";
    row.exchange_reserved_at = null;
  }
  return row;
}

function terminalResult(row) {
  if (row.status === "expired") return { ok: false, code: "EXPIRED", data: publicSession(row) };
  if (row.status === "denied") return { ok: false, code: "DENIED", data: publicSession(row) };
  if (row.status === "consumed") return { ok: false, code: "USED", data: publicSession(row) };
  return null;
}

async function readByRequestId(tx, requestId, now) {
  const rows = await tx.execute(`SELECT * FROM ${TABLE} WHERE request_id = ?`, requestId);
  const row = rows[0] || null;
  if (!row) return null;
  if (!TERMINAL.has(String(row.status)) && now >= Number(row.expires_at) && !hasExchangeReservation(row, now)) {
    await tx.execute(`UPDATE ${TABLE} SET status = 'expired', exchange_reserved_at = NULL WHERE token = ? AND status = ?`, row.token, row.status);
    row.status = "expired";
    row.exchange_reserved_at = null;
  }
  return row;
}

async function expireOtherCreatorSessions(tx, creator, now) {
  await tx.execute(
    `UPDATE ${TABLE} SET status = 'expired'
     WHERE created_by = ? AND status IN ('pending', 'claimed') AND expires_at > ?`,
    creator,
    now,
  );
}

async function reserveDesktopV3(c, input) {
  const requestId = input?.request_id;
  const token = input?.token;
  const username = input?.username;
  const role = input?.role;
  const now = validNow(input?.now);
  if (!validText(requestId, 128) || !validToken(token) || !validText(username, 64) || !validText(role, 32)) {
    return { ok: false, code: 'INVALID_INPUT' };
  }
  return c.db.transaction(async (tx) => {
    const row = await readByRequestId(tx, requestId, now);
    if (!row || row.token !== token || row.created_by !== 'desktop-v3') return { ok: false, code: 'NOT_FOUND' };
    const terminal = terminalResult(row);
    if (terminal) return terminal;
    if (row.status !== 'approved' || row.username !== username || row.role !== role) return { ok: false, code: 'NOT_APPROVED' };

    // Idempotent for this request ID: a retry after a lost RPC/D1 response may
    // resume the same reservation through the short expiry grace window.
    if (hasExchangeReservation(row, now)) return { ok: true, data: publicSession(row) };
    if (now >= Number(row.expires_at)) return { ok: false, code: 'EXPIRED' };
    await tx.execute(
      `UPDATE ${TABLE} SET exchange_reserved_at = ?
       WHERE request_id = ? AND token = ? AND status = 'approved' AND username = ? AND role = ?
         AND expires_at > ? AND exchange_reserved_at IS NULL`,
      now,
      requestId,
      token,
      username,
      role,
      now,
    );
    const updated = await readByRequestId(tx, requestId, now);
    if (updated?.token === token && updated.status === 'approved' && updated.username === username &&
      updated.role === role && updated.exchange_reserved_at !== null && updated.exchange_reserved_at !== undefined) {
      return { ok: true, data: publicSession(updated) };
    }
    return terminalResult(updated) || { ok: false, code: 'NOT_APPROVED' };
  }, { timeout: 5_000, name: 'auth-qr-reserve-desktop-exchange' });
}

export const authQrActions = {
  health: async (c) => {
    const rows = await c.db.execute("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?", TABLE);
    return { ok: Number(rows[0]?.ok || 0) === 1, schema: 1 };
  },

  create: async (c, input) => {
    const token = input?.token;
    const username = input?.username;
    const role = input?.role;
    const createdBy = input?.created_by;
    const requestId = input?.request_id == null ? null : input.request_id;
    const expiresAt = Number(input?.expires_at);
    const now = validNow(input?.now);
    if (
      !validToken(token) ||
      !validText(username, 64, true) ||
      !validText(role, 32, true) ||
      !validText(createdBy, 128) ||
      (requestId !== null && !validText(requestId, 128)) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + MAX_TTL_MS
    ) return { ok: false, code: "INVALID_INPUT" };
    if (createdBy === "pc-login" && (username || role || requestId)) return { ok: false, code: "INVALID_INPUT" };
    if (createdBy === "desktop-v3" && (!requestId || username || role)) return { ok: false, code: "INVALID_INPUT" };
    if (createdBy !== "pc-login" && createdBy !== "desktop-v3" && (!username || !role || requestId)) {
      return { ok: false, code: "INVALID_INPUT" };
    }

    return c.db.transaction(async (tx) => {
      if (requestId !== null) {
        const existingRequest = await readByRequestId(tx, requestId, now);
        if (existingRequest) {
          // A verified desktop request may retry qr/start after a lost response.
          // Return the original QR instead of creating a second session or
          // extending its expiry. Other duplicate request IDs are conflicts.
          if (createdBy !== "desktop-v3" || existingRequest.created_by !== "desktop-v3") {
            return { ok: false, code: "CONFLICT" };
          }
          const terminal = terminalResult(existingRequest);
          if (terminal) return terminal;
          return { ok: true, data: publicSession(existingRequest) };
        }
      }
      const duplicateToken = await tx.execute(`SELECT token FROM ${TABLE} WHERE token = ? LIMIT 1`, token);
      if (duplicateToken.length) return { ok: false, code: "CONFLICT" };
      await tx.execute(`DELETE FROM ${TABLE} WHERE expires_at < ?`, now - RETAIN_AFTER_EXPIRY_MS);
      if (input?.expire_previous === true) await expireOtherCreatorSessions(tx, createdBy, now);
      await tx.execute(
        `INSERT INTO ${TABLE}
          (token, username, role, created_by, status, claim_fingerprint, claim_ua, claim_ip, expires_at, consumed_at, created_at, request_id)
         VALUES (?, ?, ?, ?, 'pending', '', '', '', ?, NULL, ?, ?)`,
        token,
        username,
        role,
        createdBy,
        expiresAt,
        now,
        requestId,
      );
      const rows = await tx.execute(`SELECT * FROM ${TABLE} WHERE token = ?`, token);
      return { ok: true, data: publicSession(rows[0]) };
    }, { timeout: 5_000, name: "auth-qr-create" });
  },

  get: async (c, input) => {
    const token = input?.token;
    if (!validToken(token)) return { ok: false, code: "NOT_FOUND" };
    return c.db.transaction(async (tx) => {
      const row = await readSession(tx, token, validNow(input?.now));
      return row ? { ok: true, data: publicSession(row) } : { ok: false, code: "NOT_FOUND" };
    }, { timeout: 3_000, name: "auth-qr-read" });
  },

  getByRequestId: async (c, input) => {
    const requestId = input?.request_id;
    if (!validText(requestId, 128)) return { ok: false, code: "NOT_FOUND" };
    return c.db.transaction(async (tx) => {
      const now = validNow(input?.now);
      const row = await readByRequestId(tx, requestId, now);
      return row
        ? { ok: true, data: { ...publicSession(row), exchange_reserved: hasExchangeReservation(row, now) } }
        : { ok: false, code: "NOT_FOUND" };
    }, { timeout: 3_000, name: "auth-qr-read-request" });
  },

  claim: async (c, input) => {
    const token = input?.token;
    const fingerprint = input?.fingerprint;
    const userAgent = input?.user_agent || "";
    const ip = input?.ip || "";
    const now = validNow(input?.now);
    if (!validToken(token) || !validText(fingerprint, 128) || !validText(userAgent, 240, true) || !validText(ip, 64, true)) {
      return { ok: false, code: "INVALID_INPUT" };
    }
    return c.db.transaction(async (tx) => {
      const row = await readSession(tx, token, now);
      if (!row) return { ok: false, code: "NOT_FOUND" };
      const terminal = terminalResult(row);
      if (terminal) return terminal;
      if (row.status !== "pending" && row.status !== "claimed") return { ok: false, code: "USED", data: publicSession(row) };
      if (row.status === "claimed" && row.claim_fingerprint && row.claim_fingerprint !== fingerprint) {
        return { ok: false, code: "OTHER_DEVICE", data: publicSession(row) };
      }
      await tx.execute(
        `UPDATE ${TABLE} SET status = 'claimed', claim_fingerprint = ?, claim_ua = ?, claim_ip = ?
         WHERE token = ? AND status IN ('pending', 'claimed') AND expires_at > ?`,
        fingerprint,
        userAgent,
        ip,
        token,
        now,
      );
      const updated = await readSession(tx, token, now);
      return updated?.status === "claimed" ? { ok: true, data: publicSession(updated) } : { ok: false, code: "EXPIRED" };
    }, { timeout: 5_000, name: "auth-qr-claim" });
  },

  bindPhone: async (c, input) => {
    const token = input?.token;
    const username = input?.username;
    const role = input?.role;
    const fingerprint = input?.fingerprint;
    const userAgent = input?.user_agent || "";
    const ip = input?.ip || "";
    const confirm = input?.confirm === true;
    const now = validNow(input?.now);
    if (
      !validToken(token) || !validText(username, 64) || !validText(role, 32) ||
      !validText(fingerprint, 128) || !validText(userAgent, 240, true) || !validText(ip, 64, true)
    ) return { ok: false, code: "INVALID_INPUT" };

    return c.db.transaction(async (tx) => {
      const row = await readSession(tx, token, now);
      if (!row) return { ok: false, code: "NOT_FOUND" };
      const terminal = terminalResult(row);
      if (terminal) return terminal;
      if (row.status !== "pending" && row.status !== "claimed") return { ok: false, code: "USED", data: publicSession(row) };
      if (row.status === "claimed" && row.claim_fingerprint && row.claim_fingerprint !== fingerprint) {
        return { ok: false, code: "OTHER_DEVICE", data: publicSession(row) };
      }
      const status = confirm ? "approved" : "claimed";
      await tx.execute(
        `UPDATE ${TABLE} SET status = ?, username = ?, role = ?, claim_fingerprint = ?, claim_ua = ?, claim_ip = ?
         WHERE token = ? AND status IN ('pending', 'claimed') AND expires_at > ?`,
        status,
        username,
        role,
        fingerprint,
        userAgent,
        ip,
        token,
        now,
      );
      const updated = await readSession(tx, token, now);
      return updated?.status === status ? { ok: true, data: publicSession(updated) } : { ok: false, code: "EXPIRED" };
    }, { timeout: 5_000, name: "auth-qr-phone-bind" });
  },

  approve: async (c, input) => {
    const token = input?.token;
    const username = input?.username;
    const role = input?.role;
    const now = validNow(input?.now);
    if (!validToken(token) || !validText(username, 64) || !validText(role, 32)) return { ok: false, code: "INVALID_INPUT" };
    return c.db.transaction(async (tx) => {
      const row = await readSession(tx, token, now);
      if (!row) return { ok: false, code: "NOT_FOUND" };
      const terminal = terminalResult(row);
      if (terminal) return terminal;
      if (row.created_by !== username && role !== "owner" && role !== "admin") return { ok: false, code: "FORBIDDEN" };
      if (row.status !== "claimed") return { ok: false, code: "NOT_CLAIMED", data: publicSession(row) };
      await tx.execute(`UPDATE ${TABLE} SET status = 'approved' WHERE token = ? AND status = 'claimed' AND expires_at > ?`, token, now);
      const updated = await readSession(tx, token, now);
      return updated?.status === "approved" ? { ok: true, data: publicSession(updated) } : { ok: false, code: "EXPIRED" };
    }, { timeout: 5_000, name: "auth-qr-approve" });
  },

  deny: async (c, input) => {
    const token = input?.token;
    const username = input?.username;
    const role = input?.role;
    const now = validNow(input?.now);
    if (!validToken(token) || !validText(username, 64) || !validText(role, 32)) return { ok: false, code: "INVALID_INPUT" };
    return c.db.transaction(async (tx) => {
      const row = await readSession(tx, token, now);
      if (!row) return { ok: false, code: "NOT_FOUND" };
      const terminal = terminalResult(row);
      if (terminal) return terminal;
      if (row.created_by !== username && role !== "owner" && role !== "admin") return { ok: false, code: "FORBIDDEN" };
      if (row.exchange_reserved_at !== null && row.exchange_reserved_at !== undefined) return { ok: false, code: "USED" };
      await tx.execute(`UPDATE ${TABLE} SET status = 'denied' WHERE token = ? AND status IN ('pending', 'claimed', 'approved')`, token);
      const updated = await readSession(tx, token, now);
      return updated?.status === "denied" ? { ok: true, data: publicSession(updated) } : { ok: false, code: "USED" };
    }, { timeout: 5_000, name: "auth-qr-deny" });
  },

  consume: async (c, input) => {
    const token = input?.token;
    const fingerprint = input?.fingerprint || "";
    const now = validNow(input?.now);
    if (!validToken(token) || !validText(fingerprint, 128, true)) return { ok: false, code: "INVALID_INPUT" };
    return c.db.transaction(async (tx) => {
      const row = await readSession(tx, token, now);
      if (!row) return { ok: false, code: "NOT_FOUND" };
      const terminal = terminalResult(row);
      if (terminal) return terminal;
      if (row.exchange_reserved_at !== null && row.exchange_reserved_at !== undefined) return { ok: false, code: "USED" };
      if (row.created_by === "desktop-v3") return { ok: false, code: "DESKTOP_EXCHANGE_REQUIRED" };
      if (row.status !== "approved") return { ok: false, code: "WAIT", data: publicSession(row) };
      if (row.created_by !== "pc-login" && row.claim_fingerprint && row.claim_fingerprint !== fingerprint) {
        return { ok: false, code: "DEVICE_MISMATCH", data: publicSession(row) };
      }
      if (!row.username) return { ok: false, code: "NO_USER", data: publicSession(row) };
      await tx.execute(
        `UPDATE ${TABLE} SET status = 'consumed', consumed_at = ? WHERE token = ? AND status = 'approved' AND expires_at > ?`,
        now,
        token,
        now,
      );
      const changes = await tx.execute("SELECT changes() AS n");
      if (Number(changes[0]?.n || 0) !== 1) return { ok: false, code: "USED" };
      return { ok: true, data: publicSession({ ...row, status: "consumed", consumed_at: now }) };
    }, { timeout: 5_000, name: "auth-qr-consume" });
  },

  reserveDesktopV3,

  consumeDesktopV3: async (c, input) => {
    const requestId = input?.request_id;
    const token = input?.token;
    const username = input?.username;
    const role = input?.role;
    const now = validNow(input?.now);
    if (!validText(requestId, 128) || !validToken(token) || !validText(username, 64) || !validText(role, 32)) {
      return { ok: false, code: "INVALID_INPUT" };
    }
    return c.db.transaction(async (tx) => {
      const row = await readByRequestId(tx, requestId, now);
      if (!row || row.token !== token || row.created_by !== "desktop-v3") return { ok: false, code: "NOT_FOUND" };
      const terminal = terminalResult(row);
      if (terminal) return terminal;
      if (row.status !== "approved" || row.username !== username || row.role !== role) return { ok: false, code: "NOT_APPROVED" };
      if (!hasExchangeReservation(row, now)) return { ok: false, code: "NOT_APPROVED" };
      await tx.execute(
        `UPDATE ${TABLE} SET status = 'consumed', consumed_at = ?, exchange_reserved_at = NULL
         WHERE request_id = ? AND token = ? AND status = 'approved' AND username = ? AND role = ?
           AND exchange_reserved_at = ? AND ? <= expires_at + ?`,
        now,
        requestId,
        token,
        username,
        role,
        row.exchange_reserved_at,
        now,
        EXCHANGE_RESERVATION_GRACE_MS,
      );
      const changes = await tx.execute("SELECT changes() AS n");
      if (Number(changes[0]?.n || 0) !== 1) return { ok: false, code: "USED" };
      return { ok: true, data: publicSession({ ...row, status: "consumed", consumed_at: now, exchange_reserved_at: null }) };
    }, { timeout: 5_000, name: "auth-qr-consume-desktop" });
  },

  cancel: async (c, input) => {
    const token = input?.token;
    const now = validNow(input?.now);
    if (!validToken(token)) return { ok: false, code: "NOT_FOUND" };
    return c.db.transaction(async (tx) => {
      const row = await readSession(tx, token, now);
      if (!row) return { ok: false, code: "NOT_FOUND" };
      if (row.status === "consumed" || (row.exchange_reserved_at !== null && row.exchange_reserved_at !== undefined)) return { ok: false, code: "USED" };
      if (!TERMINAL.has(String(row.status))) {
        await tx.execute(`UPDATE ${TABLE} SET status = 'denied' WHERE token = ? AND status IN ('pending', 'claimed', 'approved')`, token);
      }
      const updated = await readSession(tx, token, now);
      return { ok: true, data: publicSession(updated) };
    }, { timeout: 5_000, name: "auth-qr-cancel" });
  },
};

export async function migrateAuthQrDb(database) {
  await database.execute(
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
      token TEXT PRIMARY KEY CHECK (length(token) IN (48, 64)),
      username TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'claimed', 'approved', 'denied', 'consumed', 'expired')),
      claim_fingerprint TEXT NOT NULL DEFAULT '',
      claim_ua TEXT NOT NULL DEFAULT '',
      claim_ip TEXT NOT NULL DEFAULT '',
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER,
      created_at INTEGER NOT NULL,
      request_id TEXT UNIQUE,
      exchange_reserved_at INTEGER
    )`,
  );
  const columns = await database.execute(`PRAGMA table_info(${TABLE})`);
  if (!columns.some((column) => column.name === 'exchange_reserved_at')) {
    await database.execute(`ALTER TABLE ${TABLE} ADD COLUMN exchange_reserved_at INTEGER`);
  }
  await database.execute(`CREATE INDEX IF NOT EXISTS atlas_auth_qr_creator_status ON ${TABLE} (created_by, status, expires_at)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS atlas_auth_qr_expiry ON ${TABLE} (expires_at)`);
}

export const authQr = actor({
  db: db({ onMigrate: migrateAuthQrDb }),
  actions: authQrActions,
});
