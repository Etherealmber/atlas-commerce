import { actor } from "rivetkit";
import { db } from "rivetkit/db";

const RESTORE_RESERVATION_MS = 20 * 60 * 1000;
const CRON_STALE_MS = 20 * 60 * 1000;
const RUN_LEASE_MS = 20 * 60 * 1000;
const MAX_JOB_BYTES = 512_000;
const RESTORE_PATCH_FIELDS = new Set([
  "status", "message", "progress", "safety_key", "safety_sha256", "restore_scope",
  "preserved_tables", "unavailable_tables", "absent_business_tables", "source_key",
  "error", "started_at", "finished_at", "tables", "rows", "work_key", "table_index",
  "table_order", "restore_mode", "safety_exported", "lossy_safety_tables",
]);
const WORKER_RESTORE_PATCH_FIELDS = new Set([
  ...RESTORE_PATCH_FIELDS,
  "commit_started", "commit_payload_hash", "commit_rows", "attempts", "next_attempt_at",
]);
const TERMINAL = new Set(["ok", "failed"]);
const ACTIVE = new Set(["running", "pending"]);

function validId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && !/[\u0000-\u001f]/.test(value);
}

function parseJson(value) {
  if (typeof value !== "string" || value.length > MAX_JOB_BYTES) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function readSlot(database, key) {
  const rows = await database.execute("SELECT value FROM restore_coordinator_state WHERE key = ?", key);
  if (!rows.length) return null;
  const value = parseJson(rows[0].value);
  if (!value) throw new Error("restore coordinator state invalid");
  return value;
}

async function writeSlot(database, key, value) {
  if (value === null) {
    await database.execute("DELETE FROM restore_coordinator_state WHERE key = ?", key);
    return;
  }
  const encoded = JSON.stringify(value);
  if (encoded.length > MAX_JOB_BYTES) throw new Error("restore coordinator record too large");
  await database.execute(
    "INSERT INTO restore_coordinator_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    key,
    encoded,
    Date.now(),
  );
}

async function transaction(c, callback, name) {
  return c.db.transaction(async (tx) => {
    const state = {
      restore: await readSlot(tx, "restore"),
      backup: await readSlot(tx, "backup"),
      lease: await readSlot(tx, "runner"),
    };
    const result = await callback(tx, state);
    if (Object.hasOwn(state, "restoreDirty")) await writeSlot(tx, "restore", state.restore);
    if (Object.hasOwn(state, "backupDirty")) await writeSlot(tx, "backup", state.backup);
    if (Object.hasOwn(state, "leaseDirty")) await writeSlot(tx, "runner", state.lease);
    return result;
  }, { timeout: 10_000, name });
}

function cleanRestorePatch(input, worker = false) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const fields = worker ? WORKER_RESTORE_PATCH_FIELDS : RESTORE_PATCH_FIELDS;
  const patch = {};
  for (const [key, value] of Object.entries(input)) if (fields.has(key)) patch[key] = value;
  if (patch.status !== undefined && ![...ACTIVE, ...TERMINAL].includes(patch.status)) return null;
  if (patch.progress !== undefined && (!Number.isFinite(patch.progress) || patch.progress < 0 || patch.progress > 100)) return null;
  if (patch.message !== undefined && (typeof patch.message !== "string" || patch.message.length > 1000)) return null;
  if (patch.error !== undefined && patch.error !== null && (typeof patch.error !== "string" || patch.error.length > 200)) return null;
  if (patch.table_order !== undefined && (!Array.isArray(patch.table_order) || patch.table_order.length > 1000 || patch.table_order.some((table) => typeof table !== "string" || table.length > 128))) return null;
  if (patch.tables !== undefined && (!Array.isArray(patch.tables) || patch.tables.length > 1000 || patch.tables.some((table) => typeof table !== "string" || table.length > 128))) return null;
  if (patch.work_key !== undefined && patch.work_key !== null && (typeof patch.work_key !== "string" || !patch.work_key.startsWith("backups/restore-work/") || patch.work_key.length > 256)) return null;
  if (patch.commit_started !== undefined && typeof patch.commit_started !== "boolean") return null;
  if (patch.commit_payload_hash !== undefined && (typeof patch.commit_payload_hash !== "string" || !/^[a-f0-9]{64}$/.test(patch.commit_payload_hash))) return null;
  if (patch.commit_rows !== undefined && (!Number.isSafeInteger(patch.commit_rows) || patch.commit_rows < 0)) return null;
  return patch;
}

function activeRestore(job) {
  return !!job && (ACTIVE.has(job.status) || job.error === "RESTORE_COMMIT_UNCERTAIN");
}

function expireUnstarted(job, now) {
  if (!job || !job.reservation_required || job.start || job.commit_started || !activeRestore(job) ||
      !Number.isFinite(job.reservation_expires_at) || now < job.reservation_expires_at) return job;
  return {
    ...job,
    status: "failed",
    error: "RESTORE_RESERVATION_EXPIRED",
    message: "Réservation expirée avant démarrage.",
    finished_at: new Date(now).toISOString(),
    progress: 100,
  };
}

function leaseMatches(lease, kind, id, token) {
  return !!lease && lease.kind === kind && lease.job_id === id && typeof token === "string" && lease.token === token;
}

function clearLease(state) {
  state.lease = null;
  state.leaseDirty = true;
}

export const restoreCoordinator = actor({
  db: db({
    onMigrate: async (database) => {
      await database.execute(
        "CREATE TABLE IF NOT EXISTS restore_coordinator_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)",
      );
    },
  }),
  actions: {
    status: async (c, request = {}) => transaction(c, async (_tx, state) => {
      const now = Date.now();
      const expired = expireUnstarted(state.restore, now);
      if (expired !== state.restore) {
        state.restore = expired;
        state.restoreDirty = true;
      }
      const restoreId = typeof request.restore_id === "string" ? request.restore_id : "";
      const backupId = typeof request.backup_id === "string" ? request.backup_id : "";
      return {
        restore: state.restore && (!restoreId || state.restore.id === restoreId) ? state.restore : null,
        backup: state.backup && (!backupId || state.backup.id === backupId) ? state.backup : null,
      };
    }, "restore-coordinator-status"),

    reserveRestore: async (c, input) => transaction(c, async (_tx, state) => {
      const now = Date.now();
      const expired = expireUnstarted(state.restore, now);
      if (expired !== state.restore) {
        state.restore = expired;
        state.restoreDirty = true;
      }
      if (!input || !validId(input.id)) return { ok: false, code: "RESTORE_JOB_INVALID" };
      if (state.restore?.id === input.id && state.restore.reservation_required && !state.restore.start && activeRestore(state.restore)) {
        state.restore = { ...state.restore, reservation_expires_at: now + RESTORE_RESERVATION_MS };
        state.restoreDirty = true;
        return { ok: true, data: state.restore, already_reserved: true };
      }
      if (activeRestore(state.restore)) return { ok: false, code: "RESTORE_BUSY_OR_FINISHED" };
      const patch = cleanRestorePatch(input);
      if (!patch || patch.status !== "running") return { ok: false, code: "RESTORE_JOB_INVALID" };
      state.restore = {
        ...patch,
        id: input.id,
        status: "running",
        start: false,
        cancel: false,
        commit_started: false,
        reservation_required: true,
        reservation_expires_at: now + RESTORE_RESERVATION_MS,
        attempts: 0,
      };
      state.restoreDirty = true;
      return { ok: true, data: state.restore };
    }, "restore-coordinator-reserve"),

    updateRestore: async (c, input) => transaction(c, async (_tx, state) => {
      const id = input?.id;
      if (!validId(id) || !state.restore || state.restore.id !== id) return { ok: false, code: "RESTORE_JOB_NOT_FOUND" };
      const current = state.restore;
      if (TERMINAL.has(current.status) || current.cancel) return { ok: false, code: "RESTORE_JOB_FINISHED" };
      const patch = cleanRestorePatch(input?.patch);
      if (!patch || patch.start === true || patch.status === "ok") return { ok: false, code: "RESTORE_JOB_INVALID" };
      const next = { ...current, ...patch, id: current.id };
      if (current.reservation_required && !current.start && activeRestore(next)) next.reservation_expires_at = Date.now() + RESTORE_RESERVATION_MS;
      if (patch.status === "failed") {
        next.finished_at ||= new Date().toISOString();
        next.progress = 100;
      }
      state.restore = next;
      state.restoreDirty = true;
      return { ok: true, data: next };
    }, "restore-coordinator-update"),

    startRestore: async (c, input) => transaction(c, async (_tx, state) => {
      const now = Date.now();
      const expired = expireUnstarted(state.restore, now);
      if (expired !== state.restore) {
        state.restore = expired;
        state.restoreDirty = true;
      }
      if (!validId(input?.id) || !state.restore || state.restore.id !== input.id || !state.restore.reservation_required || !activeRestore(state.restore)) {
        return { ok: false, code: "RESTORE_RESERVATION_EXPIRED" };
      }
      const current = state.restore;
      if (current.cancel || current.commit_started) return { ok: false, code: "RESTORE_BUSY_OR_FINISHED" };
      if (current.start) return { ok: true, data: current, already_started: true };
      if (Number.isFinite(current.reservation_expires_at) && now >= current.reservation_expires_at) return { ok: false, code: "RESTORE_RESERVATION_EXPIRED" };
      const patch = cleanRestorePatch(input.patch);
      if (!patch || patch.status === "failed" || patch.status === "ok") return { ok: false, code: "RESTORE_JOB_INVALID" };
      state.restore = { ...current, ...patch, id: current.id, status: "running", start: true, reservation_expires_at: null };
      state.restoreDirty = true;
      return { ok: true, data: state.restore };
    }, "restore-coordinator-start"),

    cancelRestore: async (c, input) => transaction(c, async (_tx, state) => {
      const job = state.restore;
      if (!job || !validId(input?.id) || job.id !== input.id || TERMINAL.has(job.status) ||
          job.commit_started || job.error === "RESTORE_COMMIT_UNCERTAIN") return { ok: false, code: "RESTORE_NOT_CANCELLABLE" };
      const failed = {
        ...job,
        status: "failed",
        message: typeof input.message === "string" ? input.message.slice(0, 500) : "Restauration annulée",
        error: "CANCELLED",
        progress: 100,
        finished_at: new Date().toISOString(),
        cancel: true,
      };
      state.restore = failed;
      state.restoreDirty = true;
      if (state.lease && leaseMatches(state.lease, "restore", job.id, state.lease.token)) clearLease(state);
      return { ok: true, data: failed };
    }, "restore-coordinator-cancel"),

    claimNext: async (c, input = {}) => transaction(c, async (_tx, state) => {
      const now = Number.isSafeInteger(input.now) ? input.now : Date.now();
      if (state.lease && Number.isFinite(state.lease.expires_at) && now < state.lease.expires_at) {
        return { claimed: false, reason: "busy" };
      }
      if (state.lease) clearLease(state);

      const expired = expireUnstarted(state.restore, now);
      if (expired !== state.restore) {
        state.restore = expired;
        state.restoreDirty = true;
      }

      const backup = state.backup;
      if (backup && ["queued", "running"].includes(backup.status)) {
        const attemptAt = Date.parse(backup.attempt_started_at || backup.started_at || backup.queued_at || "") || 0;
        const nextAttemptAt = Number.isFinite(backup.next_attempt_at) ? backup.next_attempt_at : 0;
        const staleRunning = backup.status === "running" && now - attemptAt >= CRON_STALE_MS;
        if (backup.status === "queued" || (staleRunning && now >= nextAttemptAt)) {
          const token = crypto.randomUUID();
          const running = {
            ...backup,
            status: "running",
            started_at: backup.started_at || new Date(now).toISOString(),
            attempt_started_at: new Date(now).toISOString(),
            attempts: (Number.isSafeInteger(backup.attempts) ? backup.attempts : 0) + 1,
            next_attempt_at: null,
          };
          state.backup = running;
          state.backupDirty = true;
          state.lease = { kind: "backup", job_id: running.id, token, expires_at: now + RUN_LEASE_MS };
          state.leaseDirty = true;
          return { claimed: true, kind: "backup", job: running, lease_token: token, lease_expires_at: state.lease.expires_at };
        }
      }

      const restore = state.restore;
      if (restore && restore.start && ACTIVE.has(restore.status) && now >= (Number.isFinite(restore.next_attempt_at) ? restore.next_attempt_at : 0)) {
        const token = crypto.randomUUID();
        const running = { ...restore, attempts: (Number.isSafeInteger(restore.attempts) ? restore.attempts : 0) + 1, next_attempt_at: null };
        state.restore = running;
        state.restoreDirty = true;
        state.lease = { kind: "restore", job_id: running.id, token, expires_at: now + RUN_LEASE_MS };
        state.leaseDirty = true;
        return { claimed: true, kind: "restore", job: running, lease_token: token, lease_expires_at: state.lease.expires_at };
      }
      return { claimed: false, reason: "empty" };
    }, "restore-coordinator-claim"),

    renewLease: async (c, input) => transaction(c, async (_tx, state) => {
      const lease = state.lease;
      if (!leaseMatches(lease, input?.kind, input?.id, input?.lease_token)) return { ok: false };
      lease.expires_at = Date.now() + RUN_LEASE_MS;
      state.lease = lease;
      state.leaseDirty = true;
      return { ok: true, lease_expires_at: lease.expires_at };
    }, "restore-coordinator-renew"),

    updateRestoreFromWorker: async (c, input) => transaction(c, async (_tx, state) => {
      if (!validId(input?.id) || !state.restore || state.restore.id !== input.id ||
          !leaseMatches(state.lease, "restore", input.id, input.lease_token)) return { ok: false, code: "RESTORE_LEASE_LOST" };
      const current = state.restore;
      if (current.cancel || TERMINAL.has(current.status)) return { ok: false, code: "RESTORE_JOB_FINISHED" };
      const patch = cleanRestorePatch(input.patch, true);
      if (!patch || patch.status === "ok" || patch.status === "failed") return { ok: false, code: "RESTORE_JOB_INVALID" };
      if (patch.commit_started === true && current.cancel) return { ok: false, code: "RESTORE_CANCELLED" };
      if (patch.commit_started === true && current.commit_started &&
          ((patch.commit_payload_hash && patch.commit_payload_hash !== current.commit_payload_hash) ||
           (patch.commit_rows !== undefined && patch.commit_rows !== current.commit_rows))) return { ok: false, code: "RESTORE_COMMIT_CONFLICT" };
      const next = { ...current, ...patch, id: current.id };
      state.restore = next;
      state.restoreDirty = true;
      return { ok: true, data: next };
    }, "restore-coordinator-worker-update"),

    retryRestore: async (c, input) => transaction(c, async (_tx, state) => {
      if (!validId(input?.id) || !state.restore || state.restore.id !== input.id ||
          !leaseMatches(state.lease, "restore", input.id, input.lease_token)) return { ok: false, code: "RESTORE_LEASE_LOST" };
      const patch = cleanRestorePatch(input.patch, true);
      if (!patch || patch.status === "ok" || patch.status === "failed") return { ok: false, code: "RESTORE_JOB_INVALID" };
      const delayMs = Math.min(60_000, Math.max(1_000, Number(input.delay_ms) || 5_000));
      state.restore = { ...state.restore, ...patch, status: "running", next_attempt_at: Date.now() + delayMs };
      state.restoreDirty = true;
      clearLease(state);
      return { ok: true, data: state.restore };
    }, "restore-coordinator-retry"),

    finishRestore: async (c, input) => transaction(c, async (_tx, state) => {
      if (!validId(input?.id) || !state.restore || state.restore.id !== input.id ||
          !leaseMatches(state.lease, "restore", input.id, input.lease_token)) return { ok: false, code: "RESTORE_LEASE_LOST" };
      const patch = cleanRestorePatch(input.patch);
      if (!patch || !TERMINAL.has(patch.status)) return { ok: false, code: "RESTORE_JOB_INVALID" };
      const next = { ...state.restore, ...patch, id: state.restore.id, finished_at: patch.finished_at || new Date().toISOString(), progress: 100 };
      state.restore = next;
      state.restoreDirty = true;
      clearLease(state);
      return { ok: true, data: next };
    }, "restore-coordinator-finish"),

    enqueueBackup: async (c, input = {}) => transaction(c, async (_tx, state) => {
      const now = Date.now();
      const previous = state.backup;
      if (previous && ["queued", "running"].includes(previous.status)) {
        const attemptAt = Date.parse(previous.attempt_started_at || previous.started_at || previous.queued_at || "") || 0;
        if (previous.status === "queued" || now - attemptAt < CRON_STALE_MS ||
            (state.lease && state.lease.kind === "backup" && state.lease.job_id === previous.id && now < state.lease.expires_at)) {
          return { ok: true, already_running: true, data: previous };
        }
        // A stale running job remains the source of truth. The consumer retries
        // it with the same ID; a new enqueue never overwrites an uncertain run.
        return { ok: true, already_running: true, data: previous };
      }
      const job = {
        id: `cron-${now.toString(36)}-${crypto.randomUUID().slice(0, 8)}`,
        status: "queued",
        force: input.force === true,
        skip_backup: input.skip_backup === true,
        queued_at: new Date(now).toISOString(),
        attempts: 0,
      };
      state.backup = job;
      state.backupDirty = true;
      return { ok: true, already_running: false, data: job };
    }, "restore-coordinator-enqueue-backup"),

    finishBackup: async (c, input) => transaction(c, async (_tx, state) => {
      if (!validId(input?.id) || !state.backup || state.backup.id !== input.id ||
          !leaseMatches(state.lease, "backup", input.id, input.lease_token)) return { ok: false, code: "BACKUP_LEASE_LOST" };
      const status = input.status === "ok" ? "ok" : "failed";
      const result = input.result && typeof input.result === "object" && !Array.isArray(input.result) ? input.result : {};
      const next = {
        ...state.backup,
        status,
        finished_at: new Date().toISOString(),
        result,
        failure_code: status === "failed" ? String(input.failure_code || "BACKUP_SCHEDULED_JOB_FAILED").slice(0, 80) : undefined,
        failure_stage: status === "failed" ? String(input.failure_stage || "worker_execution").slice(0, 80) : undefined,
        error: status === "failed" ? String(input.failure_code || "BACKUP_SCHEDULED_JOB_FAILED").slice(0, 80) : undefined,
        skip_reason: input.skip_reason === "cooldown" || input.skip_reason === "unchanged" ? input.skip_reason : null,
        next_attempt_at: null,
      };
      state.backup = next;
      state.backupDirty = true;
      clearLease(state);
      return { ok: true, data: next };
    }, "restore-coordinator-finish-backup"),

    health: async (c) => {
      const rows = await c.db.execute("SELECT count(*) AS n FROM restore_coordinator_state");
      if (!Number.isSafeInteger(Number(rows[0]?.n))) throw new Error("restore coordinator health invalid");
      return { ok: true, schema: 1 };
    },
  },
});
