import { shadowAbsentTableSentinel, shadowBackupCompatibility, shadowBackupEvidenceShape, shadowBackupEnvelope, shadowBackupDigest, shadowRawBackupDigest, guardedBackupDigest, shadowBackupRestoreOrder, shadowRestoreTableFilter, shadowRawSnapshotScrub, shadowScrubAction, type RustShadowEnv } from '../lib/rustShadowDiagnostics';
import { acquireBackupPublicationGate, ensureBackupPublicationGate, releaseBackupPublicationGate } from '../lib/backupPublicationGate';
import { notifyScheduledBackupFailure } from '../lib/backupFailureNotification';
import { fitsAtomicRestoreSize, MAX_ROWS as ATOMIC_MAX_ROWS, SECURITY_SENSITIVE_TABLES } from '../lib/restoreAtomicReplacement';
import { assertStagedRestoreSize, deleteStagedRestorePreimage, readStagedRestorePreimage } from '../lib/restoreStagedReplacement';
import { planTypedRestoreSnapshot, readTypedRestoreResults, typedRestoreStatements } from '../lib/typedRestoreSnapshot';
import type { Hono } from 'hono';
import { afterBusinessMutation } from '../lib/delete-coord';
import { enqueue } from '../lib/job-queue';
import { purgeOldLogs } from '../lib/apiLog';
import { withBufferedJournal } from '../lib/journalBuffered';
import { recordBackupRunHistory } from '../lib/backupRunHistory';
import { BACKUP_SNAPSHOT_PREFIX, LEGACY_BACKUP_SNAPSHOT_PREFIX, isBackupSnapshotKey } from '../../shared/backupKeys';
import { safeBackupFailureCode, safeBackupFailureDetail, safeBackupFailureReason, safeBackupFailureStage, type BackupFailureCode, type BackupFailureDetail, type BackupFailureReason, type BackupFailureStage, type BackupSkipReason } from '../../shared/backupDiagnostics';
import { ensureBankStatementMatchSchema } from './bankStatementMatches';
import { ensureBillReceiptOperations } from '../lib/billReceiptAtomic';
import { restoreReceiptGroupIfNeeded } from '../lib/restoreReceiptGroup';
import {
  boundedCoordinatorCall,
  createRestoreCoordinatorActor,
  type RestoreCoordinatorActor,
  type RestoreJobState,
} from '../lib/restoreCoordinator';

interface BackupRouteDeps {
  requireOwner: (c: any) => { ok: true; username: string } | { ok: false; response: Response };
  hmacSha256Hex: (secret: string, message: string) => Promise<string>;
  writeAudit: (db: D1Database, entry: any) => Promise<void>;
  purgeAgentConversationsOlderThan: (env: any, days?: number) => Promise<{ deleted: number }>;
  /** Injection seam for queue-route tests; production calls the Rivet RestoreCoordinator Actor. */
  createRestoreCoordinator?: (env: any) => RestoreCoordinatorActor;
}

/** D1 snapshot → R2 every 12 hours via the external cron-job.org scheduler, 7-day retention. */
const BACKUP_RETENTION_DAYS = 7;
export const BACKUP_CRON_COOLDOWN_SEC = 11.5 * 3600; // 41400s for 12-hour cron cadence
const MIN_KEEP_SNAPSHOTS = 2;
const RESTORE_WORK_MAX_AGE_MS = 24 * 3600_000;

function backupFailureCodeForStage(stage: BackupFailureStage): BackupFailureCode {
  switch (stage) {
    case 'configuration': return 'BACKUP_DATABASE_UNAVAILABLE';
    case 'database_schema': return 'BACKUP_DATABASE_SCHEMA_FAILED';
    case 'database_snapshot': return 'BACKUP_DATABASE_SNAPSHOT_FAILED';
    case 'encryption': return 'BACKUP_ENCRYPTION_FAILED';
    case 'r2_read': return 'BACKUP_R2_LIST_FAILED';
    case 'r2_snapshot_write': return 'BACKUP_R2_SNAPSHOT_WRITE_FAILED';
    case 'r2_latest_write': return 'BACKUP_R2_LATEST_WRITE_FAILED';
    case 'r2_index_write': return 'BACKUP_R2_INDEX_WRITE_FAILED';
    case 'publication_gate': return 'BACKUP_PUBLICATION_GATE_UNAVAILABLE';
    case 'queue': return 'BACKUP_QUEUE_UNAVAILABLE';
    case 'status': return 'BACKUP_STATUS_UNAVAILABLE';
    case 'worker_execution': return 'BACKUP_WORKER_EXECUTION_FAILED';
    default: return 'BACKUP_SCHEDULED_JOB_FAILED';
  }
}

function backupFailureReasonForStage(stage: BackupFailureStage, error: unknown): BackupFailureReason | null {
  if (stage !== 'database_snapshot') return null;
  if (error instanceof BackupSnapshotReadError) return 'database_read_failed';
  const message = error instanceof Error ? error.message : '';
  switch (message) {
    case 'Backup snapshot incomplete': return 'snapshot_incomplete';
    case 'Backup schema changed during snapshot': return 'snapshot_schema_changed';
    case 'Backup snapshot exceeds row limit': return 'snapshot_row_limit';
    case 'Backup snapshot exceeds size limit': return 'snapshot_size_limit';
    case 'Backup schema unavailable': return 'snapshot_schema_unavailable';
    case 'Backup tombstones invalid': return 'tombstones_invalid';
    case 'Backup tombstones unavailable': return 'tombstones_unavailable';
    case 'Backup tombstones changed': return 'tombstones_changed';
    case 'Receipt snapshot incomplete':
    case 'Receipt snapshot incomplete or exceeds row limit': return 'receipt_snapshot_incomplete';
    case 'Receipt snapshot tables missing': return 'receipt_snapshot_tables_missing';
    case 'Bank match snapshot tables missing':
    case 'Bank match snapshot incomplete': return 'bank_match_snapshot_incomplete';
    default: return 'database_read_failed';
  }
}

type BackupSnapshotStatementContext = {
  operation: BackupFailureDetail['operation'];
  table: string | null;
  requiredColumns?: readonly string[];
};

class BackupSnapshotReadError extends Error {
  constructor(readonly failureDetail: BackupFailureDetail) {
    super('Backup snapshot database read failed');
    this.name = 'BackupSnapshotReadError';
  }
}

function backupErrorMessages(error: unknown): string[] {
  const messages: string[] = [];
  const seen = new Set<object>();
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current === 'string') { messages.push(current); break; }
    if (typeof current !== 'object' || seen.has(current)) break;
    seen.add(current);
    try {
      const record = current as { message?: unknown; code?: unknown; cause?: unknown };
      if (typeof record.message === 'string') messages.push(record.message);
      if (typeof record.code === 'string') messages.push(record.code);
      current = record.cause;
    } catch { break; }
  }
  return messages;
}

function backupDatabaseErrorCode(error: unknown): BackupFailureDetail['database_error_code'] {
  const text = backupErrorMessages(error).join(' ').toUpperCase();
  const sqliteCodes: BackupFailureDetail['database_error_code'][] = [
    'SQLITE_AUTH', 'SQLITE_BUSY', 'SQLITE_CONSTRAINT', 'SQLITE_SCHEMA', 'SQLITE_MISMATCH',
    'SQLITE_TOOBIG', 'SQLITE_FULL', 'SQLITE_CORRUPT', 'SQLITE_READONLY', 'SQLITE_ABORT', 'SQLITE_ERROR',
  ];
  return sqliteCodes.find(code => text.includes(code)) || 'D1_ERROR';
}

function backupSnapshotFailureDetail(
  context: BackupSnapshotStatementContext,
  error: unknown,
): BackupFailureDetail {
  return {
    operation: context.operation,
    table: context.table,
    database_error_code: backupDatabaseErrorCode(error),
  };
}

function statementIndexFromError(error: unknown, count: number): number | null {
  const seen = new Set<object>();
  let current = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object' && !seen.has(current); depth += 1) {
    seen.add(current);
    try {
      const record = current as Record<string, unknown>;
      for (const key of ['statementIndex', 'statement_index', 'failedStatementIndex', 'failed_statement_index']) {
        const index = record[key];
        if (Number.isSafeInteger(index) && Number(index) >= 0 && Number(index) < count) return Number(index);
      }
      current = record.cause;
    } catch { break; }
  }
  return null;
}

async function diagnoseSnapshotBatchFailure(
  db: D1Database,
  contexts: BackupSnapshotStatementContext[],
  error: unknown,
): Promise<BackupFailureDetail> {
  const messages = backupErrorMessages(error);
  const text = messages.join(' ');
  const statementIndex = statementIndexFromError(error, contexts.length);
  let context = statementIndex === null ? undefined : contexts[statementIndex];

  if (!context) {
    const missingTable = /no such table:\s*["'`]?([a-z_][a-z0-9_]*)/i.exec(text)?.[1]?.toLowerCase();
    if (missingTable) context = contexts.find(item => item.table?.toLowerCase() === missingTable);
  }

  if (!context) {
    const missingColumn = /no such column:\s*["'`]?([a-z_][a-z0-9_]*)/i.exec(text)?.[1]?.toLowerCase();
    const candidates = missingColumn
      ? contexts.filter(item => item.table && item.requiredColumns?.some(column => column.toLowerCase() === missingColumn))
      : [];
    if (candidates.length) {
      try {
        const schemaResults = await db.batch(candidates.map(item => db.prepare('SELECT name FROM pragma_table_info(?)').bind(item.table)));
        if (Array.isArray(schemaResults) && schemaResults.length === candidates.length) {
          context = candidates.find((item, index) => {
            const result = schemaResults[index] as { success?: boolean; results?: Array<{ name?: unknown }> } | undefined;
            return result?.success !== false && Array.isArray(result?.results)
              && !result.results.some(row => String(row?.name || '').toLowerCase() === missingColumn);
          });
        }
      } catch { /* detail stays at the batch level if schema inspection is unavailable */ }
    }
  }

  return backupSnapshotFailureDetail(context || { operation: 'snapshot_batch', table: null }, error);
}

function backupFailureMessage(value: unknown): string {
  const code = safeBackupFailureCode(value) || 'BACKUP_SCHEDULED_JOB_FAILED';
  const messages: Record<BackupFailureCode, string> = {
    BACKUP_DATABASE_UNAVAILABLE: 'Base D1 indisponible pour la sauvegarde.',
    BACKUP_R2_UNAVAILABLE: 'Stockage R2 indisponible pour la sauvegarde.',
    BACKUP_ENCRYPTION_KEY_MISSING: 'Clé de chiffrement de sauvegarde manquante.',
    BACKUP_DATABASE_SCHEMA_FAILED: 'Impossible de lire le schéma de la base D1.',
    BACKUP_DATABASE_SNAPSHOT_FAILED: 'La lecture cohérente de la base D1 a échoué.',
    BACKUP_ENCRYPTION_FAILED: 'Le chiffrement de la sauvegarde a échoué.',
    BACKUP_R2_LIST_FAILED: 'La liste des objets R2 est indisponible ou incomplète.',
    BACKUP_R2_SNAPSHOT_WRITE_FAILED: 'L’écriture du snapshot dans R2 a échoué.',
    BACKUP_R2_LATEST_WRITE_FAILED: 'La publication du pointeur latest dans R2 a échoué.',
    BACKUP_R2_INDEX_WRITE_FAILED: 'La publication de l’index dans R2 a échoué.',
    BACKUP_PUBLICATION_GATE_BUSY_OR_UNCERTAIN: 'Une autre sauvegarde est active ou une publication précédente reste incertaine.',
    BACKUP_PUBLICATION_GATE_UNCERTAIN: 'Le résultat de publication est incertain ; vérifiez R2 avant de réessayer.',
    BACKUP_PUBLICATION_GATE_UNAVAILABLE: 'Le verrou de publication de sauvegarde est indisponible.',
    BACKUP_QUEUE_UNAVAILABLE: 'La mise en file de la sauvegarde planifiée n’a pas pu être confirmée.',
    BACKUP_STATUS_UNAVAILABLE: 'Le statut de la tâche planifiée est indisponible.',
    BACKUP_SCHEDULED_JOB_TIMEOUT: 'La tâche planifiée a dépassé le délai de vérification.',
    BACKUP_STORAGE_UNAVAILABLE: 'Le stockage opérationnel de la tâche est indisponible.',
    BACKUP_WORKER_EXECUTION_FAILED: 'L’exécution de la sauvegarde a échoué.',
    BACKUP_SCHEDULED_JOB_FAILED: 'La sauvegarde planifiée a échoué. Vérifiez le diagnostic avant de réessayer.',
  };
  return messages[code];
}

/** Derive AES-256 key from backup secret (ADMIN_BACKUP_TOKEN or BACKUP_ENCRYPTION_KEY). */
async function backupCryptoKey(env: any): Promise<CryptoKey | null> {
  const secret = String(
    (env as any).BACKUP_ENCRYPTION_KEY || (env as any).ADMIN_BACKUP_TOKEN || '',
  ).trim();
  if (!secret) return null;
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('atlas-bkp-v1:' + secret));
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function b64encode(buf: ArrayBuffer | Uint8Array): string {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return btoa(s);
}

function b64decode(s: string): Uint8Array {
  const bin = atob(s);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

/** Read while writing: awaiting the write first deadlocks once the output
 * exceeds the readable side's buffer (larger snapshots never finish). */
async function pipeThroughTransform(stream: { writable: WritableStream<any>; readable: ReadableStream<any> }, input: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const output = new Response(stream.readable).arrayBuffer();
  const writer = stream.writable.getWriter();
  const written = writer.write(new Uint8Array(input)).then(() => writer.close());
  const [buf] = await Promise.all([output, written]);
  return new Uint8Array(buf);
}

async function gzipBytes(input: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof CompressionStream === 'undefined') return new Uint8Array(input);
  const cs = new CompressionStream('gzip');
  return pipeThroughTransform(cs, input);
}

async function gunzipBytes(input: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream unavailable');
  }
  const ds = new DecompressionStream('gzip');
  return pipeThroughTransform(ds, input);
}

/**
 * Compress (gzip) + encrypt plain JSON → binary .abk (ABK2 + IV + AES-GCM ciphertext).
 * Opaque on CDN: no readable JSON if the object is public, 5-10x smaller than raw JSON.
 */
export async function encryptBackupBody(
  env: any,
  plainJson: string,
): Promise<{
  ok: true;
  bytes: Uint8Array;
  envelopeJson: string;
  fmt: 'ABK2' | 'ABK1';
  rawBytes: number;
  sha256: string;
} | { ok: false; error: string }> {
  const key = await backupCryptoKey(env);
  if (!key) {
    return { ok: false, error: 'ADMIN_BACKUP_TOKEN (ou BACKUP_ENCRYPTION_KEY) requis pour chiffrer les sauvegardes' };
  }
  const rawU8 = new TextEncoder().encode(plainJson);
  const shaDigest = await crypto.subtle.digest('SHA-256', new Uint8Array(rawU8));
  const sha256 = [...new Uint8Array(shaDigest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const useGzip = typeof CompressionStream !== 'undefined';
  const payloadU8: Uint8Array<ArrayBuffer> = useGzip ? await gzipBytes(rawU8) : new Uint8Array(rawU8);
  const fmt: 'ABK2' | 'ABK1' = useGzip ? 'ABK2' : 'ABK1';
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      payloadU8,
    ),
  );
  // Binary: magic "ABK2" (or "ABK1") (4) + iv (12) + ciphertext
  const magic = new TextEncoder().encode(fmt);
  const bytes = new Uint8Array(4 + 12 + ct.length);
  bytes.set(magic, 0);
  bytes.set(iv, 4);
  bytes.set(ct, 16);
  // Optional download-friendly envelope (never written to public CDN as sole format)
  const envelopeJson = JSON.stringify({
    fmt: 'atlas-backup-enc-v1',
    alg: 'AES-256-GCM',
    iv: b64encode(iv),
    ct: b64encode(ct),
    app: 'atlas-commerce',
    exported_at: new Date().toISOString(),
  });
  return { ok: true, bytes, envelopeJson, fmt, rawBytes: rawU8.length, sha256 };
}

export async function decryptBackupBytes(env: any, data: ArrayBuffer | Uint8Array | string): Promise<any | null> {
  const key = await backupCryptoKey(env);
  // Binary ABK2 (gzip + AES-GCM) or ABK1 (raw UTF-8 + AES-GCM)
  if (typeof data !== 'string') {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    const isAbk = u8.length > 16 && u8[0] === 0x41 && u8[1] === 0x42 && u8[2] === 0x4b && (u8[3] === 0x31 || u8[3] === 0x32);
    if (isAbk) {
      if (!key) return null;
      try {
        const iv = u8.slice(4, 16);
        const ct = u8.slice(16);
        const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct));
        const raw = u8[3] === 0x32 ? await gunzipBytes(plain) : plain;
        return JSON.parse(new TextDecoder().decode(raw));
      } catch {
        return null;
      }
    }
    // try as text
    data = new TextDecoder().decode(u8);
  }
  const trimmed = String(data || '').trim();
  if (!trimmed) return null;
  let parsed: any;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  // Legacy plaintext
  if (parsed?.tables && typeof parsed.tables === 'object' && !parsed.fmt) {
    return parsed;
  }
  if (parsed?.fmt !== 'atlas-backup-enc-v1' || !parsed.iv || !parsed.ct) {
    return null;
  }
  if (!key) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(b64decode(String(parsed.iv))) },
      key,
      new Uint8Array(b64decode(String(parsed.ct))),
    );
    // Legacy JSON envelopes carried raw JSON; newer exporters can wrap the
    // same gzip payload as ABK2. Inspect only after authenticated decryption.
    const bytes = new Uint8Array(plain);
    const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzipBytes(bytes) : bytes;
    return JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return null;
  }
}

/** Encrypt temporary restore work and bind it to a single restore job. */
export async function encryptRestoreWork(env: any, jobId: string, tables: Record<string, unknown>, exportedAt: unknown): Promise<Uint8Array> {
  const encrypted = await encryptBackupBody(env, JSON.stringify({ kind: 'restore_work_v1', job_id: jobId, tables, exported_at: exportedAt }));
  if (!encrypted.ok) throw new Error('RESTORE_WORK_ENCRYPTION_UNAVAILABLE');
  return encrypted.bytes;
}

/** Do not accept the legacy plaintext format for newly encrypted work objects. */
export async function decryptRestoreWork(env: any, jobId: string, bytes: ArrayBuffer): Promise<Record<string, unknown>> {
  const data = new Uint8Array(bytes);
  const magic = new TextDecoder().decode(data.slice(0, 4));
  if (magic !== 'ABK1' && magic !== 'ABK2') throw new Error('RESTORE_PAYLOAD_INVALID');
  const payload = await decryptBackupBytes(env, data);
  if (payload?.kind !== 'restore_work_v1' || payload.job_id !== jobId || !payload.tables || typeof payload.tables !== 'object' || Array.isArray(payload.tables)) throw new Error('RESTORE_PAYLOAD_INVALID');
  return payload.tables;
}

/** @deprecated name kept for callers */
async function decryptBackupBody(env: any, raw: string): Promise<any | null> {
  return decryptBackupBytes(env, raw);
}

const DELETED_ACCOUNTS_CONFIG_KEY = 'deleted_accounts_tombstones';
const V5_INDEX_KEY = 'backups/v5/index.abk';
const V5_CHECKED_KEY = 'backups/v5/checked';

/** Upload time (ms) of the v5 index — written by every backup run — or 0 when unknown. */
export async function lastBackupRunAt(env: any): Promise<number> {
  const uploaded = async (key: string) => {
    try {
      const head = await env?.IMAGES?.head?.(key);
      const at = head?.uploaded instanceof Date ? head.uploaded.getTime() : Date.parse(String(head?.uploaded || ''));
      return Number.isFinite(at) && at > 0 ? at : 0;
    } catch { return 0; }
  };
  return Math.max(await uploaded(V5_INDEX_KEY), await uploaded(V5_CHECKED_KEY));
}
const V5_TABLE_PREFIX = 'backups/v5/tables/';
// These tables are archived but never selected for the current restore.
const ARCHIVE_ONLY_TABLES = new Set(['employees', 'employee_payments', 'employee_attendance', 'payroll_settings', 'payroll_runs', 'payroll_lines', 'cash_shifts', 'cash_shift_movements']);
const LOG_CAPPED_BACKUP_ORDER: Record<string, readonly string[]> = {
  login_attempts: ['id'],
  // These are keyed by IP and idempotency key, not by an auto-increment id.
  ip_reputation: ['updated_at', 'ip'],
  idempotency_keys: ['created_at', 'key'],
  audit_log: ['id'],
  assist_audit: ['id'],
};
const LOG_CAPPED_BACKUP_TABLES = new Set(Object.keys(LOG_CAPPED_BACKUP_ORDER));

function backupTableReadSql(table: string, rowLimit: number, useLogCap: boolean): string {
  const orderColumns = useLogCap ? LOG_CAPPED_BACKUP_ORDER[table] : undefined;
  if (!orderColumns) return `SELECT * FROM ${table} LIMIT ${rowLimit}`;
  // Use identifier quoting that fails closed when a schema column is absent;
  // SQLite's legacy double-quoted-string compatibility can treat missing
  // double-quoted names as literals and silently skip the intended ordering.
  const descending = orderColumns.map(column => `\`${column}\` DESC`).join(', ');
  const ascending = orderColumns.map(column => `\`${column}\` ASC`).join(', ');
  return `SELECT * FROM (SELECT * FROM ${table} ORDER BY ${descending} LIMIT 5000) ORDER BY ${ascending}`;
}
export const ACCOUNT_SCRUB_TABLES: ReadonlySet<string> = new Set([
  // An employee record is retained, but links to deleted accounts are scrubbed.
  'employees',
  'app_users',
  'trusted_devices',
  'webauthn_credentials',
  'push_tokens',
  'device_push_tokens',
  'mobile_preferences',
  'snake_scores',
  'assist_audit',
  'assist_approval',
  'assist_prop',
  'audit_log',
]);

async function sha256TextHex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function loadDeletedAccountTombstones(db: D1Database | undefined): Promise<string[]> {
  if (!db) return [];
  try {
    const row = (await db
      .prepare(`SELECT value FROM app_config WHERE key = ?`)
      .bind(DELETED_ACCOUNTS_CONFIG_KEY)
      .first()) as { value?: string } | null;
    if (!row?.value) return [];
    const parsed = JSON.parse(String(row.value));
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map((u) => String(u || '').trim().toLowerCase()).filter(Boolean))];
  } catch {
    return [];
  }
}

// Match the whitespace removed by JavaScript String.trim when checking old
// tombstones. The account-creation guard must use the same normalization as
// snapshot scrubbing, including for legacy entries. SQLite lower() only folds
// ASCII, so creation fails closed on non-ASCII tombstone names.
const TOMBSTONE_WHITESPACE_SQL = "'\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'";

/** SQL predicate with one username bind. Use inside the same statement or D1
 * transaction as creation; a malformed existing list causes the statement to fail. */
export const DELETED_USERNAME_AVAILABLE_SQL = `NOT EXISTS (
  SELECT 1 FROM app_config WHERE key = 'deleted_accounts_tombstones' AND CASE
    WHEN app_config.value IS NULL OR NOT json_valid(app_config.value) THEN json('invalid tombstones')
    WHEN json_type(app_config.value) <> 'array' THEN json('invalid tombstones')
    WHEN EXISTS (SELECT 1 FROM json_each(app_config.value)
      WHERE type <> 'text' OR length(trim(value, ${TOMBSTONE_WHITESPACE_SQL})) = 0
        OR trim(value, ${TOMBSTONE_WHITESPACE_SQL}) GLOB '*[^ -~]*') THEN json('invalid tombstones')
    ELSE EXISTS (SELECT 1 FROM json_each(app_config.value)
      WHERE lower(trim(value, ${TOMBSTONE_WHITESPACE_SQL})) = ?)
  END
)`;

/** Prepare an atomic, idempotent tombstone append. Include this statement in the
 * same D1 batch as account deletion so neither can commit alone. */
export function prepareDeletedAccountTombstone(db: D1Database, username: string): D1PreparedStatement {
  const clean = String(username || '').trim().toLowerCase();
  if (!clean) throw new Error('Invalid deleted account username');
  return db.prepare(`INSERT INTO app_config (key, value)
    SELECT ?, ? WHERE CASE WHEN EXISTS (SELECT 1 FROM backup_publication_gate WHERE slot = 1)
      THEN json('backup publication in progress') ELSE 1 END
    ON CONFLICT(key) DO UPDATE SET value = CASE
      WHEN app_config.value IS NULL OR NOT json_valid(app_config.value) THEN json('invalid tombstones')
      WHEN json_type(app_config.value) <> 'array' THEN json('invalid tombstones')
      WHEN EXISTS (SELECT 1 FROM json_each(app_config.value)
                   WHERE type <> 'text' OR length(trim(value, ${TOMBSTONE_WHITESPACE_SQL})) = 0) THEN json('invalid tombstones')
      WHEN EXISTS (SELECT 1 FROM json_each(app_config.value)
                   WHERE lower(trim(value, ${TOMBSTONE_WHITESPACE_SQL})) = ?) THEN app_config.value
      ELSE json_insert(app_config.value, '$[#]', ?)
    END`).bind(DELETED_ACCOUNTS_CONFIG_KEY, JSON.stringify([clean]), clean, clean);
}

async function recordDeletedAccountTombstone(db: D1Database | undefined, username: string): Promise<void> {
  if (!db) throw new Error('D1 unavailable for account tombstone');
  const current = await loadDeletedAccountTombstones(db);
  if (current.includes(username)) return;
  await ensureBackupPublicationGate(db);
  const result = await prepareDeletedAccountTombstone(db, username).run();
  if ((result as { success: boolean }).success === false) throw new Error('Account tombstone write failed');
}

export function scrubAccountFromBackupPayload(
  payload: any,
  usernames: string | string[],
  shadowEnv?: RustShadowEnv,
): { payload: any; changed: boolean } {
  shadowRawSnapshotScrub(shadowEnv, payload, usernames, (copy, names) => scrubAccountFromBackupPayload(copy, names));
  const targets = new Set(
    (Array.isArray(usernames) ? usernames : [usernames])
      .map((u) => String(u || '').trim().toLowerCase())
      .filter(Boolean),
  );
  if (!payload || typeof payload !== 'object' || !targets.size) {
    return { payload, changed: false };
  }
  let changed = false;
  if (payload.tables && typeof payload.tables === 'object') {
    for (const tableName of ACCOUNT_SCRUB_TABLES) {
      const rows = payload.tables[tableName];
      if (!Array.isArray(rows) || !rows.length) continue;
      if (tableName === 'employees') {
        payload.tables[tableName] = rows.map((row: any) => {
          if (!row || typeof row !== 'object') return row;
          const matched = targets.has(String(row.user_username || '').trim().toLowerCase());
          shadowScrubAction(shadowEnv, 1, matched, false, matched ? 2 : 0);
          if (!matched) return row;
          changed = true;
          return { ...row, user_username: '', ...(Object.hasOwn(row, 'badge_code') ? { badge_code: '' } : {}) };
        });
        continue;
      }
      const filtered = rows.filter((row: any) => {
        if (!row || typeof row !== 'object') return true;
        const uname = String(row.username || row.requested_by || '').trim().toLowerCase();
        const userMatch = !!uname && targets.has(uname);
        if (userMatch) { shadowScrubAction(shadowEnv, tableName === 'audit_log' ? 2 : 0, true, false, 1); return false; }
        if (tableName === 'audit_log') {
          const ent = String(row.entity || '').trim().toLowerCase();
          const entityMatch = !!ent && targets.has(ent);
          shadowScrubAction(shadowEnv, 2, false, entityMatch, entityMatch ? 1 : 0);
          if (entityMatch) return false;
        } else shadowScrubAction(shadowEnv, 0, false, false, 0);
        return true;
      });
      if (filtered.length !== rows.length) {
        payload.tables[tableName] = filtered;
        changed = true;
      }
    }
  }
  if (Array.isArray(payload.r2_object_keys)) {
    const filteredKeys = payload.r2_object_keys.filter((k: unknown) => {
      const key = String(k || '').toLowerCase();
      for (const u of targets) {
        if (key.startsWith(`agent-chats/v2/${u}/`) || key.startsWith(`agent-chats/${u}/`)) {
          return false;
        }
      }
      return true;
    });
    if (filteredKeys.length !== payload.r2_object_keys.length) {
      payload.r2_object_keys = filteredKeys;
      changed = true;
    }
  }
  return { payload, changed };
}

/**
 * Remove a deleted account from R2 chat transcripts and encrypted backups (latest, v5 incremental chunks,
 * and recent snapshots) and record a tombstone so future backups/restores never re-introduce it.
 */
export async function purgeDeletedAccountFromBackups(
  env: any,
  username: string,
): Promise<{ scrubbed: number; deletedObjects: number; scrubFailed: number }> {
  const clean = String(username || '').trim().toLowerCase();
  if (!clean) return { scrubbed: 0, deletedObjects: 0, scrubFailed: 0 };
  await recordDeletedAccountTombstone(env?.DB, clean);
  let scrubbed = 0;
  let deletedObjects = 0;
  let scrubFailed = 0;
  if (!env?.IMAGES) return { scrubbed, deletedObjects, scrubFailed };

  // 1. Delete encrypted Agent chat transcripts belonging to this user
  const safeUser = clean.replace(/[^a-zA-Z0-9._@-]/g, '_').slice(0, 64);
  for (const prefix of [`agent-chats/v2/${safeUser}/`, `agent-chats/${safeUser}/`, `agent-chats/v2/${clean}/`, `agent-chats/${clean}/`]) {
    try {
      let cursor: string | undefined;
      do {
        const page: any = await env.IMAGES.list({ prefix, ...(cursor ? { cursor } : {}), limit: 200 });
        for (const obj of page?.objects || []) {
          try {
            await env.IMAGES.delete(obj.key);
            deletedObjects++;
          } catch { /* */ }
        }
        cursor = page?.truncated ? page.cursor : undefined;
      } while (cursor);
    } catch { /* */ }
  }

  // Compare-and-swap avoids replacing a newer backup with the stale object
  // read by this scrubber. On conflict reread and scrub the newer contents.
  // This protects each R2 object, not publication across D1 and multiple keys.
  const scrubObject = async (key: string, customType: string, chunkTable?: string): Promise<void> => {
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const obj = await env.IMAGES.get(key);
        if (!obj) return;
        if (typeof obj.etag !== 'string' || !obj.etag) throw new Error('R2 object version unavailable');
        const dec = await decryptBackupBytes(env, await obj.arrayBuffer());
        if (!dec) throw new Error('Backup unreadable');
        let next: any;
        if (chunkTable) {
          if (!Array.isArray(dec.rows)) throw new Error('Backup chunk invalid');
          const { payload, changed } = scrubAccountFromBackupPayload({ tables: { [chunkTable]: dec.rows } }, clean, env);
          if (!changed) return;
          const rows = payload.tables[chunkTable];
          next = { ...dec, rows, hash: await sha256TextHex(JSON.stringify(rows)) };
        } else {
          const { payload, changed } = scrubAccountFromBackupPayload(dec, clean, env);
          if (!changed) return;
          next = payload;
        }
        const enc = await encryptBackupBody(env, JSON.stringify(next));
        if (!enc.ok) throw new Error('Backup encryption unavailable');
        const written = await env.IMAGES.put(key, enc.bytes, {
          onlyIf: { etagMatches: obj.etag },
          httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'private, no-store' },
          customMetadata: { type: customType, fmt: enc.fmt },
        });
        if (written) { scrubbed++; return; }
      }
      throw new Error('R2 object changed repeatedly');
    } catch { scrubFailed++; }
  };

  // 2. Scrub latest and per-table chunks without clobbering newer writes.
  await scrubObject('backups/latest.abk', 'backup_latest_enc');
  for (const tbl of ACCOUNT_SCRUB_TABLES) {
    await scrubObject(`${V5_TABLE_PREFIX}${tbl}.abk`, 'backup_v5_table', tbl);
  }

  // 3. Scrub recent snapshots in both the current and legacy layouts, plus
  // pre-revert copies; older backups are deleted so erasure cannot be undone.
  for (const prefix of [BACKUP_SNAPSHOT_PREFIX, LEGACY_BACKUP_SNAPSHOT_PREFIX, 'backups/pre-revert/']) {
    try {
      const allObjs: Array<{ key: string; uploadedMs: number }> = [];
      let cursor: string | undefined;
      do {
        const page: any = await env.IMAGES.list({ prefix, ...(cursor ? { cursor } : {}), limit: 500 });
        for (const o of page?.objects || []) {
          const objectKey = String(o?.key || '');
          if (prefix === 'backups/pre-revert/' ? !objectKey.endsWith('.abk') : !isBackupSnapshotKey(objectKey)) continue;
          allObjs.push({
            key: objectKey,
            uploadedMs: o.uploaded ? new Date(o.uploaded).getTime() : 0,
          });
        }
        cursor = page?.truncated ? page.cursor : undefined;
      } while (cursor);
      allObjs.sort((a, b) => b.uploadedMs - a.uploadedMs);
      const keepRecent = allObjs.slice(0, 6);
      const purgeOlder = allObjs.slice(6);
      for (const item of keepRecent) {
        const type = prefix === 'backups/pre-revert/' ? 'pre_revert_enc'
          : prefix === LEGACY_BACKUP_SNAPSHOT_PREFIX ? 'backup_30m_enc' : 'backup_snapshot_enc';
        await scrubObject(item.key, type);
      }
      for (const item of purgeOlder) {
        try {
          await env.IMAGES.delete(item.key);
          deletedObjects++;
        } catch { /* */ }
      }
    } catch { /* */ }
  }

  // Force next cron backup to re-evaluate cleanly
  try {
    if (env.CACHE) await env.CACHE.delete('g1:backup:last-run');
  } catch { /* */ }
  await afterBusinessMutation(env.CACHE, env);
  if (scrubFailed) console.error('backup_account_scrub_incomplete', { failed_objects: scrubFailed });
  return { scrubbed, deletedObjects, scrubFailed };
}

interface V5TableMeta {
  maxId: number;
  hash: string;
  rowCount: number;
}
interface V5BackupIndex {
  version: 5;
  lastFullAt: number;
  r2KeysHash: string;
  publishedSha256?: string;
  tables: Record<string, V5TableMeta>;
}

async function runDailyBackupUncoordinated(
  env: any,
  opts?: { forceFull?: boolean; consistent?: boolean; recoveryKey?: string; recoveryBy?: string },
): Promise<{
  ok: boolean;
  key?: string;
  error?: string;
  bytes?: number;
  r2_keys?: number;
  skipped?: boolean;
  changed_tables?: number;
  snapshot_sha256?: string;
  failure_code?: BackupFailureCode;
  failure_stage?: BackupFailureStage;
  failure_reason?: BackupFailureReason | null;
  failure_detail?: BackupFailureDetail | null;
}> {
  let failureStage: BackupFailureStage = 'configuration';
  try {
    if (!env.DB) return { ok: false, error: 'D1 DB binding missing', failure_code: 'BACKUP_DATABASE_UNAVAILABLE', failure_stage: failureStage };
    if (!env.IMAGES) return { ok: false, error: 'R2 IMAGES binding missing', failure_code: 'BACKUP_R2_UNAVAILABLE', failure_stage: failureStage };
    failureStage = 'encryption';
    if (!await backupCryptoKey(env)) return { ok: false, error: 'ADMIN_BACKUP_TOKEN (ou BACKUP_ENCRYPTION_KEY) requis pour chiffrer les sauvegardes', failure_code: 'BACKUP_ENCRYPTION_KEY_MISSING', failure_stage: failureStage };
    if (opts?.recoveryKey && (!opts.consistent || !opts.forceFull || !/^backups\/pre-revert\/atlas-prerevert-[a-f0-9-]+\.abk$/.test(opts.recoveryKey))) throw new Error('Invalid recovery key');
    // Full snapshot — every business + Atlas table we know about (missing tables are skipped)
    const tables = [
      'products', 'product_images', 'product_categories', 'product_units', 'product_catalog',
      'categories', 'units', 'catalog_settings',
      'clients', 'vendors',
      // Captured for recovery but not yet eligible for automatic replacement.
      'employees', 'employee_payments', 'employee_attendance',
      'payroll_settings', 'payroll_runs', 'payroll_lines',
      'cash_shifts', 'cash_shift_movements',
      'invoices', 'invoice_items', 'invoice_payments', 'invoice_ubl_clearance',
      'quotes', 'bills', 'bill_items', 'bill_payments', 'purchase_orders', 'bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals',
      'receipts', 'expenses', 'bank_statement_matches', 'bank_statement_match_events', 'delivery_notes', 'delivery_note_items',
      'company_settings', 'app_config', 'app_users', 'document_counters', 'audit_log',
      'stock_locations', 'stock_levels', 'stock_movements', 'stock_location_qty', 'stock_location_revisions',
      'stock_cost_layers', 'warehouse_stock', 'warehouses',
      'mobile_actions', 'reorder_suggestions', 'auto_transfer_rules',
      'assist_audit', 'assist_approval', 'assist_prop',
      'push_tokens', 'webhooks', 'api_keys', 'idempotency_keys',
      'trusted_devices', 'webauthn_credentials',
      // security noise optional but kept for full restore
      'login_attempts', 'ip_reputation',
    ].filter(t => !opts?.recoveryKey || !ARCHIVE_ONLY_TABLES.has(t));
    failureStage = 'r2_read';
    let prevIndex: V5BackupIndex | null = null;
    if (!opts?.forceFull) {
      try {
        const idxObj = await env.IMAGES.get(V5_INDEX_KEY);
        if (idxObj) {
          const dec = await decryptBackupBytes(env, await idxObj.arrayBuffer());
          if (dec?.version === 5 && dec.tables && typeof dec.tables === 'object') {
            prevIndex = dec as V5BackupIndex;
          }
        }
      } catch {
        prevIndex = null;
      }
    }

    failureStage = 'database_schema';
    let tombstones = opts?.consistent ? [] : await loadDeletedAccountTombstones(env.DB);
    const payload: Record<string, any> = {
      exported_at: new Date().toISOString(),
      version: 2,
      app: 'atlas-commerce',
      tables: {},
      r2_object_keys: [] as string[],
    };
    // Query existing tables dynamically so absent legacy tables don't spam D1 error logs
    const existingTables = new Set<string>();
    const tableScan = await env.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all();
    if (tableScan.success === false || !Array.isArray(tableScan.results)) throw new Error('Backup schema scan unavailable');
    for (const r of tableScan.results as any[]) {
      if (r?.name) existingTables.add(String(r.name));
    }

    failureStage = 'database_snapshot';
    const receiptSnapshot = new Map<string, any[]>();
    if (opts?.consistent) {
      // Schema is discovered first, then rechecked in the same transaction as
      // all table reads. Missing/dropped or newly created tables fail closed.
      const names = tables.filter(t => existingTables.has(t));
      // Scheduled backups retain their existing log caps and support larger
      // databases than the bounded manual/recovery path, but still fail
      // rather than fall back to a mixed-time snapshot.
      const maxRows = opts.forceFull ? 5000 : 50000;
      const maxBytes = (opts.forceFull ? 8 : 32) * 1024 * 1024;
      // Avoid reproducing account-scrubbed data or security credentials in the
      // typed evidence. Those tables cannot use this future restore guard.
      const typedNames = opts.recoveryKey ? names.filter(t => !ACCOUNT_SCRUB_TABLES.has(t) && !SECURITY_SENSITIVE_TABLES.has(t)) : [];
      const typedPlans = await planTypedRestoreSnapshot(env.DB, typedNames);
      const stmts = names.map(t => env.DB.prepare(backupTableReadSql(t, maxRows + 1, !opts.forceFull)));
      const statementContexts: BackupSnapshotStatementContext[] = names.map(table => ({
        operation: 'table_read',
        table,
        ...(!opts.forceFull && LOG_CAPPED_BACKUP_ORDER[table] ? { requiredColumns: LOG_CAPPED_BACKUP_ORDER[table] } : {}),
      }));
      const typedStatements = typedRestoreStatements(env.DB, typedPlans, maxRows + 1);
      stmts.push(...typedStatements);
      for (const plan of typedPlans) {
        statementContexts.push({ operation: 'table_read', table: plan.table }, { operation: 'table_read', table: plan.table });
      }
      stmts.push(env.DB.prepare(opts.recoveryKey
        ? `SELECT name, sql FROM sqlite_master WHERE type = 'table'`
        : `SELECT name FROM sqlite_master WHERE type = 'table'`));
      statementContexts.push({ operation: 'snapshot_batch', table: null });
      let results: any[];
      try {
        results = await env.DB.batch(stmts);
      } catch (error) {
        throw new BackupSnapshotReadError(await diagnoseSnapshotBatchFailure(env.DB, statementContexts, error));
      }
      if (!Array.isArray(results) || results.length !== stmts.length) throw new Error('Backup snapshot incomplete');
      const failedStatement = results.findIndex((result: any) => result?.success === false || !Array.isArray(result?.results));
      if (failedStatement >= 0) {
        const failedContext = statementContexts[failedStatement] || { operation: 'snapshot_batch', table: null };
        throw new BackupSnapshotReadError(backupSnapshotFailureDetail(failedContext, results[failedStatement]?.error));
      }
      const schemaRows = results[results.length - 1].results;
      const schema = new Set(schemaRows.map((r: any) => String(r?.name || '')));
      if (tables.some(t => existingTables.has(t) !== schema.has(t))) throw new Error('Backup schema changed during snapshot');
      if (opts.recoveryKey) {
        // Exact table DDL is captured in the same transaction as rows, not in
        // the earlier discovery query. This evidence alone is not a fence.
        const ddl: Record<string, string> = {};
        for (const name of names) {
          const matches = schemaRows.filter((r: any) => r?.name === name);
          if (matches.length !== 1 || typeof matches[0].sql !== 'string' || !matches[0].sql) throw new Error('Backup schema unavailable');
          ddl[name] = matches[0].sql;
        }
        payload.d1_schema = ddl;
      }
      let total = 0;
      for (let i = 0; i < names.length; i++) {
        const rows = results[i].results;
        total += rows.length;
        if (total > maxRows) throw new Error('Backup snapshot exceeds row limit');
        receiptSnapshot.set(names[i], rows);
      }
      if (opts.recoveryKey) payload.d1_typed = readTypedRestoreResults(typedPlans, results.slice(names.length, results.length - 1), receiptSnapshot);
      if (new TextEncoder().encode(JSON.stringify({ tables: [...receiptSnapshot], schema: payload.d1_schema || {}, typed: payload.d1_typed || {} })).length > maxBytes) throw new Error('Backup snapshot exceeds size limit');
      const tombstoneRow = receiptSnapshot.get('app_config')?.find((row: any) => row?.key === DELETED_ACCOUNTS_CONFIG_KEY);
      if (tombstoneRow) {
        let parsed: unknown;
        try {
          if (typeof tombstoneRow.value !== 'string') throw new Error('Invalid tombstone value');
          parsed = JSON.parse(tombstoneRow.value);
        } catch { throw new Error('Backup tombstones invalid'); }
        if (!Array.isArray(parsed) || parsed.some((u: unknown) => typeof u !== 'string' || !u.trim())) throw new Error('Backup tombstones invalid');
        tombstones = [...new Set(parsed.map((u: string) => u.trim().toLowerCase()))];
      }
      if (['bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals'].some(t => (receiptSnapshot.get(t)?.length || 0) > 0) &&
          ['bills', 'bill_items', 'products', 'bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals', 'stock_locations', 'stock_location_qty', 'stock_location_revisions', 'stock_movements'].some(t => !receiptSnapshot.has(t))) throw new Error('Receipt snapshot tables missing');
    } else {
      // Receipt batches change all of these together. Read the existing subset in
      // one D1 transaction, rather than letting a receipt land between table reads.
      // A missing/incomplete table, concurrent restore, other legacy writers and
      // fallback merge restores can still make a backup unsuitable for recovery.
      const receiptGroup = ['bills', 'bill_items', 'bill_payments', 'bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals', 'products', 'stock_locations', 'stock_location_qty', 'stock_location_revisions', 'stock_movements'];
      if (existingTables.has('bill_receipt_operations')) {
        const names = receiptGroup.filter(t => existingTables.has(t));
        const results = await env.DB.batch(names.map(t => env.DB.prepare(`SELECT * FROM ${t} LIMIT 200001`)));
        if (results.length !== names.length) throw new Error('Receipt snapshot incomplete');
        for (let i = 0; i < names.length; i++) {
          if (results[i]?.success === false || !Array.isArray(results[i]?.results) || results[i].results.length > 200000) throw new Error('Receipt snapshot incomplete or exceeds row limit');
          receiptSnapshot.set(names[i], results[i].results);
        }
        // Lazy initialization may have created empty history before the remaining
        // inventory tables. Only a nonempty history requires the full group.
        if (['bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals'].some(t => (receiptSnapshot.get(t)?.length || 0) > 0) &&
            ['bills', 'bill_items', 'products', 'bill_receipt_lines', 'bill_receipt_reversals', 'stock_locations', 'stock_location_qty', 'stock_location_revisions', 'stock_movements'].some(t => !existingTables.has(t))) throw new Error('Receipt snapshot tables missing');
      }
    }

    // This is an additional fail-closed check, not a D1/R2 publication lock:
    // a deletion can still commit between this read and an R2 write.
    const assertTombstonesUnchanged = async () => {
      if (!opts?.consistent) return;
      if (!existingTables.has('app_config')) {
        const schema = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='app_config'").all();
        if (schema?.success === false || !Array.isArray(schema?.results) || schema.results.some((row: any) => row?.name === 'app_config')) throw new Error('Backup tombstones changed');
        return;
      }
      const result = await env.DB.prepare('SELECT value FROM app_config WHERE key = ?').bind(DELETED_ACCOUNTS_CONFIG_KEY).all();
      if (result?.success === false || !Array.isArray(result?.results) || result.results.length > 1) throw new Error('Backup tombstones unavailable');
      let current: string[] = [];
      if (result.results.length) {
        const value = result.results[0]?.value;
        if (typeof value !== 'string') throw new Error('Backup tombstones invalid');
        let parsed: unknown;
        try { parsed = JSON.parse(value); } catch { throw new Error('Backup tombstones invalid'); }
        if (!Array.isArray(parsed) || parsed.some(u => typeof u !== 'string' || !u.trim())) throw new Error('Backup tombstones invalid');
        current = [...new Set(parsed.map((u: string) => u.trim().toLowerCase()))];
      }
      if (JSON.stringify([...current].sort()) !== JSON.stringify([...tombstones].sort())) throw new Error('Backup tombstones changed');
    };

    // The match and event tables form a history pair. In non-consistent
    // backups, read both in one transaction, including the valid empty case.
    if (!opts?.consistent) {
      const names = ['bank_statement_matches', 'bank_statement_match_events'].filter(t => existingTables.has(t));
      if (names.length === 1) throw new Error('Bank match snapshot tables missing');
      if (names.length === 2) {
        const results = await env.DB.batch(names.map(t => env.DB.prepare(`SELECT * FROM ${t} LIMIT 200001`)));
        if (!Array.isArray(results) || results.length !== names.length || results.some((r: any) => r?.success === false || !Array.isArray(r?.results) || r.results.length > 200000)) throw new Error('Bank match snapshot incomplete');
        for (let i = 0; i < names.length; i++) receiptSnapshot.set(names[i], results[i].results);
      }
    }

    const nextIndex: V5BackupIndex = {
      version: 5,
      lastFullAt: prevIndex && !opts?.forceFull ? prevIndex.lastFullAt : Date.now(),
      r2KeysHash: '',
      tables: {},
    };
    let changedTables = 0;

    for (const t of tables) {
      if ((opts?.consistent || existingTables.size > 0) && !existingTables.has(t)) {
        payload.tables[t] = { error: 'table_missing_or_skip' };
        continue;
      }
      const prevMeta = prevIndex?.tables?.[t];
      const logCapped = LOG_CAPPED_BACKUP_TABLES.has(t);
      let rows: any[] | null = receiptSnapshot.get(t) ?? null;
      let maxId = 0;

      // MAX(id) cannot detect edits or deletion of older rows. Read the
      // current table even when the previous encrypted chunk is available.
      if (rows === null) {
        const sql = backupTableReadSql(t, 200001, logCapped);
        let readResult: any;
        try { readResult = await env.DB.prepare(sql).all(); }
        catch (error) {
          throw new BackupSnapshotReadError(backupSnapshotFailureDetail({ operation: 'table_read', table: t, requiredColumns: LOG_CAPPED_BACKUP_ORDER[t] }, error));
        }
        const { results, success } = readResult || {};
        if (success === false) {
          throw new BackupSnapshotReadError(backupSnapshotFailureDetail({ operation: 'table_read', table: t, requiredColumns: LOG_CAPPED_BACKUP_ORDER[t] }, readResult?.error));
        }
        if (!Array.isArray(results) || (!logCapped && results.length > 200000)) throw new Error('Backup table incomplete or exceeds row limit');
        const fetched: any[] = results;
        // Capped logs: newest 5000, returned oldest-first by the outer ORDER BY.
        rows = fetched;
        for (const r of rows) {
          const idNum = Number(r?.id || 0);
          if (idNum > maxId) maxId = idNum;
        }
      }

      if (receiptSnapshot.has(t)) {
        for (const r of rows ?? []) maxId = Math.max(maxId, Number(r?.id || 0));
      }
      if (!logCapped && (rows?.length || 0) > 200000) throw new Error('Backup table exceeds row limit');
      let finalRows: any[] = rows ?? [];
      // Apply deleted-account tombstones before hashing or storing
      if (tombstones.length && ACCOUNT_SCRUB_TABLES.has(t) && finalRows.length) {
        const scrubbed = scrubAccountFromBackupPayload({ tables: { [t]: finalRows } }, tombstones, env);
        finalRows = scrubbed.payload.tables[t];
      }

      payload.tables[t] = finalRows;
      const hash = await sha256TextHex(JSON.stringify(finalRows));
      nextIndex.tables[t] = { maxId, hash, rowCount: finalRows.length };
      if (!prevMeta || prevMeta.hash !== hash) {
        changedTables++;
        if (opts?.recoveryKey) continue;
        failureStage = 'encryption';
        const chunkEnc = await encryptBackupBody(env, JSON.stringify({ table: t, maxId, hash, rows: finalRows }));
        if (!chunkEnc.ok) return { ok: false, error: chunkEnc.error, failure_code: 'BACKUP_ENCRYPTION_FAILED', failure_stage: failureStage };
        if (ACCOUNT_SCRUB_TABLES.has(t)) {
          failureStage = 'database_snapshot';
          await assertTombstonesUnchanged();
        }
        failureStage = 'r2_snapshot_write';
        await env.IMAGES.put(`${V5_TABLE_PREFIX}${t}.abk`, chunkEnc.bytes, {
          httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'private, no-store' },
          customMetadata: { type: 'backup_v5_table', table: t, fmt: 'ABK1' },
        });
      }
    }

    // A table can disappear from the schema. It is absent from nextIndex,
    // so count that as a change rather than reusing an obsolete full snapshot.
    if (prevIndex) changedTables += Object.keys(prevIndex.tables).filter(t => !Object.hasOwn(nextIndex.tables, t)).length;

    // If receipt tables were first created during the separate reads, a
    // receipt may have landed between them. Reject rather than publish a mixed
    // snapshot. Once the schema existed at the start, the group read is batched.
    if (!opts?.consistent && !existingTables.has('bill_receipt_operations')) {
      const schemaCheck = await env.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bill_receipt_operations'`).all();
      if (!Array.isArray(schemaCheck.results)) throw new Error('Backup schema scan unavailable');
      if (schemaCheck.results.some((r: any) => r?.name === 'bill_receipt_operations')) throw new Error('Receipt schema changed during backup');
    }

    // Index of R2 objects (images + prior backups) — not full binary re-copy.
    // Do not publish a snapshot with a silently partial list after an R2 error.
    failureStage = 'r2_read';
    let cursor: string | undefined;
    let listed = 0;
    const seenCursors = new Set<string>();
    do {
      const page: any = await env.IMAGES.list({ ...(cursor ? { cursor } : {}), limit: 500, prefix: '' });
      if (!page || !Array.isArray(page.objects)) throw new Error('Backup R2 listing incomplete');
      for (const obj of page.objects) {
        const objKey = String(obj?.key || '');
        if (!objKey) throw new Error('Backup R2 listing incomplete');
        if (objKey.startsWith('backups/')) continue; // skip nested backup noise
        if (tombstones.some((u) => objKey.toLowerCase().startsWith(`agent-chats/v2/${u}/`) || objKey.toLowerCase().startsWith(`agent-chats/${u}/`))) continue;
        if (listed >= 5000) throw new Error('Backup R2 listing exceeds key limit');
        payload.r2_object_keys.push(objKey);
        listed++;
      }
      if (page.truncated) {
        const next = typeof page.cursor === 'string' ? page.cursor : '';
        if (!next || seenCursors.has(next)) throw new Error('Backup R2 listing incomplete');
        seenCursors.add(next);
        cursor = next;
      } else cursor = undefined;
    } while (cursor);

    nextIndex.r2KeysHash = await sha256TextHex(JSON.stringify(payload.r2_object_keys));
    const r2Changed = !prevIndex || prevIndex.r2KeysHash !== nextIndex.r2KeysHash;

    // Avoid writing duplicate full .abk snapshots to R2 when nothing changed since last snapshot
    if (!opts?.forceFull && prevIndex && changedTables === 0 && !r2Changed) {
      const latestHead = await env.IMAGES.head('backups/latest.abk').catch(() => null);
      if (prevIndex.publishedSha256 && latestHead?.customMetadata?.sha256 === prevIndex.publishedSha256) {
        // A successful unchanged check also advances the cron cooldown.
        failureStage = 'r2_index_write';
        await env.IMAGES.put(V5_CHECKED_KEY, '', { httpMetadata: { cacheControl: 'private, no-store' } });
        return {
          ok: true,
          skipped: true,
          changed_tables: 0,
          key: 'backups/latest.abk',
          r2_keys: payload.r2_object_keys.length,
        };
      }
    }

    failureStage = 'encryption';
    const plain = JSON.stringify(payload);
    const enc = await encryptBackupBody(env, plain);
    if (!enc.ok) return { ok: false, error: enc.error, failure_code: 'BACKUP_ENCRYPTION_FAILED', failure_stage: failureStage };
    // A safety copy must never overwrite latest or the incremental chunks and
    // index, which may concurrently belong to a different backup run.
    if (opts?.recoveryKey) {
      failureStage = 'database_snapshot';
      await assertTombstonesUnchanged();
      failureStage = 'r2_snapshot_write';
      await env.IMAGES.put(opts.recoveryKey, enc.bytes, {
        httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'private, no-store' },
        customMetadata: { type: 'pre_revert_enc', by: opts.recoveryBy || '', fmt: enc.fmt },
      });
      return { ok: true, skipped: false, key: opts.recoveryKey, bytes: enc.bytes.length, r2_keys: payload.r2_object_keys.length, snapshot_sha256: enc.sha256 };
    }
    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const totalRows = Object.values(nextIndex.tables).reduce((acc, m) => acc + (m?.rowCount || 0), 0);
    const tablesCount = Object.keys(nextIndex.tables).length;
    const key = `${BACKUP_SNAPSHOT_PREFIX}atlas-${stamp}-${crypto.randomUUID()}.abk`;
    failureStage = 'database_snapshot';
    await assertTombstonesUnchanged();
    failureStage = 'r2_snapshot_write';
    await env.IMAGES.put(key, enc.bytes, {
      httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'private, no-store' },
      customMetadata: {
        type: 'backup_snapshot_enc',
        version: '5',
        fmt: enc.fmt,
        sha256: enc.sha256,
        raw_bytes: String(enc.rawBytes),
        tables_count: String(tablesCount),
        total_rows: String(totalRows),
      },
    });
    // Latest pointer (encrypted binary) — does not touch unrelated R2 objects
    failureStage = 'database_snapshot';
    try { await assertTombstonesUnchanged(); } catch (error) {
      // The archive has a unique key owned by this run. Remove it if the
      // account-erasure state changed between archive and latest publication.
      try { await env.IMAGES.delete(key); } catch { /* best effort */ }
      throw error;
    }
    failureStage = 'r2_latest_write';
    await env.IMAGES.put('backups/latest.abk', enc.bytes, {
      httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'private, no-store' },
      customMetadata: {
        type: 'backup_latest_enc',
        version: '5',
        fmt: enc.fmt,
        sha256: enc.sha256,
        raw_bytes: String(enc.rawBytes),
        tables_count: String(tablesCount),
        total_rows: String(totalRows),
        source: key,
      },
    });
    // Publish the index only after the full snapshot and latest pointer exist.
    // If publication fails, retaining the old index makes the next run retry.
    nextIndex.publishedSha256 = enc.sha256;
    failureStage = 'encryption';
    const idxEnc = await encryptBackupBody(env, JSON.stringify(nextIndex));
    if (!idxEnc.ok) return { ok: false, error: idxEnc.error, failure_code: 'BACKUP_ENCRYPTION_FAILED', failure_stage: failureStage };
    failureStage = 'r2_index_write';
    await env.IMAGES.put(V5_INDEX_KEY, idxEnc.bytes, {
      httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'private, no-store' },
      customMetadata: { type: 'backup_v5_index', fmt: 'ABK1' },
    });
    return {
      ok: true,
      skipped: false,
      changed_tables: changedTables,
      key,
      bytes: enc.bytes.length,
      r2_keys: payload.r2_object_keys.length,
    };
  } catch (e: any) {
    const stage = safeBackupFailureStage(failureStage) || 'unknown';
    return {
      ok: false,
      error: e?.message || 'backup failed',
      failure_code: backupFailureCodeForStage(stage),
      failure_stage: stage,
      failure_reason: backupFailureReasonForStage(stage, e),
      failure_detail: e instanceof BackupSnapshotReadError ? safeBackupFailureDetail(e.failureDetail) : null,
    };
  }
}

/** Serialize backup capture/publication against account-deletion transactions.
 * A failed or unconfirmed R2 write deliberately leaves a non-expiring gate. */
export async function runDailyBackup(
  env: any,
  opts?: { forceFull?: boolean; consistent?: boolean; recoveryKey?: string; recoveryBy?: string },
): Promise<{ ok: boolean; key?: string; error?: string; bytes?: number; r2_keys?: number; skipped?: boolean; changed_tables?: number; snapshot_sha256?: string; failure_code?: BackupFailureCode; failure_stage?: BackupFailureStage; failure_reason?: BackupFailureReason | null; failure_detail?: BackupFailureDetail | null }> {
  if (!env.DB) return { ok: false, error: 'D1 DB binding missing', failure_code: 'BACKUP_DATABASE_UNAVAILABLE', failure_stage: 'configuration' };
  if (!env.IMAGES) return { ok: false, error: 'R2 IMAGES binding missing', failure_code: 'BACKUP_R2_UNAVAILABLE', failure_stage: 'configuration' };
  const token = crypto.randomUUID();
  try { await acquireBackupPublicationGate(env.DB, token); }
  catch (error) {
    const reason = String((error as Error)?.message || '');
    const failureCode = safeBackupFailureCode(reason) || 'BACKUP_PUBLICATION_GATE_UNAVAILABLE';
    return { ok: false, error: reason || failureCode, failure_code: failureCode, failure_stage: 'publication_gate' };
  }
  let uncertain = false;
  const original = env.IMAGES;
  const guardedBucket = new Proxy(original, {
    get(target, prop) {
      if (prop === 'put') return async (...args: any[]) => {
        try { return await target.put(...args); }
        catch (error) { uncertain = true; throw error; }
      };
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  let result: Awaited<ReturnType<typeof runDailyBackupUncoordinated>>;
  try { result = await runDailyBackupUncoordinated({ ...env, IMAGES: guardedBucket }, opts); }
  catch { uncertain = true; return { ok: false, error: 'BACKUP_PUBLICATION_GATE_UNCERTAIN', failure_code: 'BACKUP_PUBLICATION_GATE_UNCERTAIN', failure_stage: 'publication_gate' }; }
  finally {
    if (!uncertain) {
      try { await releaseBackupPublicationGate(env.DB, token); }
      catch { uncertain = true; }
    }
  }
  if (uncertain) {
    const uncertainWriteStage = !result.ok && ['r2_snapshot_write', 'r2_latest_write', 'r2_index_write'].includes(String(result.failure_stage))
      ? result.failure_stage : 'publication_gate';
    return {
      ok: false,
      error: 'BACKUP_PUBLICATION_GATE_UNCERTAIN',
      failure_code: 'BACKUP_PUBLICATION_GATE_UNCERTAIN',
      failure_stage: uncertainWriteStage,
    };
  }
  return result;
}


/** Whether the whole-database bounded safety copy would exceed its row limit. */
async function liveRestoreRowsExceed(db: D1Database, limit: number): Promise<boolean> {
  const scan = await db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'restore_*'`).all();
  const names = (scan.results || []).map((r: any) => String(r.name)).filter(n => SAFE_SQL_IDENT_RE.test(n));
  if (!names.length) return false;
  const counts = await db.batch(names.map(n => db.prepare(`SELECT count(*) AS n FROM "${n}"`)));
  return counts.reduce((total, r: any) => total + Number(r?.results?.[0]?.n || 0), 0) > limit;
}

/** Require a fresh, retrievable pre-restore copy; this alone does not make restore atomic. */
export async function createPreRestoreBackupEvidence(env: any, username: string, backup = runDailyBackup): Promise<{ key: string; sha256: string }> {
  try {
    if (!env.IMAGES) throw new Error();
    const key = `backups/pre-revert/atlas-prerevert-${crypto.randomUUID()}.abk`;
    const result = await backup(env, { forceFull: true, consistent: true, recoveryKey: key, recoveryBy: username });
    if (!result.ok || result.key !== key || result.skipped) throw new Error();
    const object = await env.IMAGES.get(result.key);
    if (!object) throw new Error();
    const bytes = await object.arrayBuffer();
    const header = new Uint8Array(bytes);
    const validHeader = !(header.length <= 16 || header[0] !== 0x41 || header[1] !== 0x42 || header[2] !== 0x4b || (header[3] !== 0x31 && header[3] !== 0x32));
    shadowBackupEnvelope(env, header, validHeader);
    if (!validHeader) throw new Error();
    const payload = await decryptBackupBytes(env, bytes);
    if (!payload || payload.app !== 'atlas-commerce' || !payload.tables || typeof payload.tables !== 'object' || Array.isArray(payload.tables) || !payload.d1_schema || typeof payload.d1_schema !== 'object' || Array.isArray(payload.d1_schema) || !result.snapshot_sha256) throw new Error();
    const serializedPayload = JSON.stringify(payload);
    const computedSha256 = await sha256TextHex(serializedPayload);
    shadowBackupDigest(env, computedSha256, result.snapshot_sha256);
    if (typeof result.snapshot_sha256 === 'string') shadowRawBackupDigest(env, serializedPayload, result.snapshot_sha256, computedSha256 === result.snapshot_sha256);
    const workerDigestMatches = computedSha256 === result.snapshot_sha256;
    const verifiedDigest = payload.version === 2 && typeof result.snapshot_sha256 === 'string'
      ? guardedBackupDigest(env, serializedPayload, result.snapshot_sha256, workerDigestMatches)
      : workerDigestMatches;
    if (!verifiedDigest) throw new Error();
    const capturedTables = Object.keys(payload.tables).filter(name => Array.isArray(payload.tables[name]));
    const typedNames = capturedTables.filter(name => !ACCOUNT_SCRUB_TABLES.has(name) && !SECURITY_SENSITIVE_TABLES.has(name));
    shadowBackupEvidenceShape(env, capturedTables, payload.d1_schema, payload.tables, typedNames, payload.d1_typed);
    if (capturedTables.length !== Object.keys(payload.d1_schema).length || capturedTables.some(name => typeof payload.d1_schema[name] !== 'string' || !payload.d1_schema[name])) throw new Error();
    if (!payload.d1_typed || typeof payload.d1_typed !== 'object' || Array.isArray(payload.d1_typed) || Object.keys(payload.d1_typed).length !== typedNames.length || typedNames.some(name => !Array.isArray(payload.d1_typed[name]?.columns) || !Array.isArray(payload.d1_typed[name]?.rows) || payload.d1_typed[name].rows.length !== payload.tables[name].length)) throw new Error();
    return { key, sha256: result.snapshot_sha256 };
  } catch {
    throw new Error('PRE_RESTORE_BACKUP_FAILED');
  }
}

export async function createPreRestoreBackup(env: any, username: string, backup = runDailyBackup): Promise<string> {
  return (await createPreRestoreBackupEvidence(env, username, backup)).key;
}

/** Read only the exact verified recovery snapshot associated with a job.
 * An account-erasure scrub may replace or remove the R2 object; reject that
 * change rather than comparing against a different snapshot. */
export async function readPreRestoreBackupEvidence(env: any, key: string, sha256: string): Promise<{ typed: Record<string, any>; schema: Record<string, string> }> {
  try {
    if (!/^backups\/pre-revert\/atlas-prerevert-[a-f0-9-]+\.abk$/.test(key) || !/^[a-f0-9]{64}$/.test(sha256) || !env.IMAGES) throw new Error();
    const obj = await env.IMAGES.get(key);
    if (!obj) throw new Error();
    const bytes = await obj.arrayBuffer();
    const header = new Uint8Array(bytes);
    const validHeader = !(header.length <= 16 || header[0] !== 0x41 || header[1] !== 0x42 || header[2] !== 0x4b || (header[3] !== 0x31 && header[3] !== 0x32));
    shadowBackupEnvelope(env, header, validHeader);
    if (!validHeader) throw new Error();
    const payload = await decryptBackupBytes(env, bytes);
    if (!payload || payload.app !== 'atlas-commerce' || !payload.d1_typed || typeof payload.d1_typed !== 'object' || Array.isArray(payload.d1_typed) || !payload.d1_schema || typeof payload.d1_schema !== 'object' || Array.isArray(payload.d1_schema) || await sha256TextHex(JSON.stringify(payload)) !== sha256) throw new Error();
    return { typed: payload.d1_typed, schema: payload.d1_schema };
  } catch { throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID'); }
}


/** Export a committed staged restore pre-image as an encrypted pre-revert
 * backup and verify the stored object before the D1 copy may be deleted. */
export async function exportStagedRestorePreimage(env: any, jobId: string): Promise<{ key: string; sha256: string; lossy_tables: string[] }> {
  if (!env.DB || !env.IMAGES || !/^[a-zA-Z0-9_-]{1,80}$/.test(jobId)) throw new Error('RESTORE_SAFETY_EXPORT_FAILED');
  const preimage = await readStagedRestorePreimage(env.DB, jobId);
  const payload = {
    version: 2, app: 'atlas-commerce', exported_at: new Date().toISOString(),
    kind: 'staged_restore_preimage', restore_job_id: jobId,
    tables: preimage.tables, d1_schema: preimage.d1_schema, d1_typed: preimage.d1_typed, lossy_tables: preimage.lossy_tables,
  };
  const plain = JSON.stringify(payload);
  const encrypted = await encryptBackupBody(env, plain);
  if (!encrypted.ok) throw new Error('RESTORE_SAFETY_EXPORT_FAILED');
  const key = `backups/pre-revert/atlas-prerevert-staged-${jobId}.abk`;
  await env.IMAGES.put(key, encrypted.bytes, {
    httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'private, no-store' },
    customMetadata: { type: 'staged_restore_preimage', job: jobId, sha256: encrypted.sha256 },
  });
  const stored = await env.IMAGES.get(key);
  const verified = stored ? await decryptBackupBytes(env, await stored.arrayBuffer()) : null;
  if (!verified || await sha256TextHex(JSON.stringify(verified)) !== encrypted.sha256) throw new Error('RESTORE_SAFETY_EXPORT_FAILED');
  return { key, sha256: encrypted.sha256, lossy_tables: preimage.lossy_tables };
}

/** Remove the D1 pre-image after its export has been verified. */
export async function discardStagedRestorePreimage(env: any, jobId: string): Promise<void> {
  await deleteStagedRestorePreimage(env.DB, jobId);
}

/* ─── Backup / restore HMAC gate + 7-day retention ─── */

function backupTokenFromRequest(c: any): string {
  return String(
    c.req.header('X-Admin-Backup-Token') ||
    c.req.header('x-admin-backup-token') ||
    '',
  ).trim();
}


/**
 * Purge encrypted snapshot + pre-revert backups older than 7 days while always retaining
 * at least MIN_KEEP_SNAPSHOTS newest archives across current and legacy snapshot prefixes.
 * Also prunes stale backups/restore-work/ scratch objects (>24h). Does not touch unrelated R2 objects.
 */
export type CronBackupJob = {
  id: string;
  status: 'queued' | 'running' | 'ok' | 'failed';
  force?: boolean;
  skip_backup?: boolean;
  queued_at: string;
  /** First start time for history; retained when an alarm retry resumes the job. */
  started_at?: string;
  /** Start time of the current alarm attempt; used only for stale-job detection. */
  attempt_started_at?: string;
  finished_at?: string;
  attempts?: number;
  result?: Record<string, unknown>;
  failure_code?: BackupFailureCode;
  failure_stage?: BackupFailureStage;
  skip_reason?: BackupSkipReason;
  error?: string;
};

type BackupHistoryRow = {
  source: 'scheduled' | 'synchronous' | 'unknown';
  started_at: string | null;
  finished_at: string | null;
  outcome: 'created' | 'unchanged' | 'cooldown' | 'failed' | 'unknown';
  changed_tables: number | null;
  bytes: number | null;
  failure_code: BackupFailureCode | null;
  failure_stage: BackupFailureStage | null;
  skip_reason: BackupSkipReason;
};

const BACKUP_HISTORY_LIMIT = 50;
type BackupHistoryResult = { data: BackupHistoryRow[]; truncated: boolean; limit: number };

/** Return only safe operational metadata; never expose backup keys or errors. */
async function readBackupRunHistory(db: D1Database | undefined): Promise<BackupHistoryResult> {
  if (!db) throw new Error('history unavailable');
  // Read one extra row so callers can distinguish a complete history from the
  // bounded view. A failed D1 result is never treated as an empty history.
  const result = await db.prepare(`SELECT source, started_at, finished_at, outcome, changed_tables, bytes, failure_code, failure_stage, skip_reason FROM backup_run_history ORDER BY finished_at DESC, id DESC LIMIT ${BACKUP_HISTORY_LIMIT + 1}`).all<Record<string, unknown>>();
  if ((result as { success?: boolean }).success === false || !Array.isArray(result.results)) throw new Error('history unavailable');
  const safeCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  const sources = new Set(['scheduled', 'synchronous']);
  const outcomes = new Set(['created', 'unchanged', 'cooldown', 'failed']);
  const skipReasons = new Set(['cooldown', 'unchanged']);
  const rawRows = result.results;
  const rows = rawRows.slice(0, BACKUP_HISTORY_LIMIT).map((value: Record<string, unknown>) => ({
    source: sources.has(String(value.source)) ? String(value.source) as BackupHistoryRow['source'] : 'unknown',
    started_at: typeof value.started_at === 'string' ? value.started_at.slice(0, 40) : null,
    finished_at: typeof value.finished_at === 'string' ? value.finished_at.slice(0, 40) : null,
    outcome: outcomes.has(String(value.outcome)) ? String(value.outcome) as BackupHistoryRow['outcome'] : 'unknown',
    changed_tables: safeCount(value.changed_tables),
    bytes: safeCount(value.bytes),
    failure_code: safeBackupFailureCode(value.failure_code),
    failure_stage: safeBackupFailureStage(value.failure_stage),
    skip_reason: skipReasons.has(String(value.skip_reason)) ? String(value.skip_reason) as BackupSkipReason : null,
  }));
  return { data: rows, truncated: rawRows.length > BACKUP_HISTORY_LIMIT, limit: BACKUP_HISTORY_LIMIT };
}

/** Shared enqueue path for the authenticated external HTTP scheduler. */
export async function enqueueCronBackup(env: any, coordinator: RestoreCoordinatorActor, force = false): Promise<{
  job: CronBackupJob; skipped: boolean; alreadyRunning: boolean;
}> {
  const lastRunAt = force ? 0 : await lastBackupRunAt(env);
  const skipBackup = !force && lastRunAt > 0 && Date.now() - lastRunAt < BACKUP_CRON_COOLDOWN_SEC * 1000;
  let result: Awaited<ReturnType<RestoreCoordinatorActor['enqueueBackup']>>;
  try {
    result = await boundedCoordinatorCall(coordinator.enqueueBackup({ force, skip_backup: skipBackup }));
  } catch { throw new Error('BACKUP_QUEUE_UNAVAILABLE'); }
  const job = result.data as CronBackupJob | undefined;
  if (!result.ok || !job?.id || !['queued', 'running'].includes(job.status)) throw new Error('BACKUP_QUEUE_UNAVAILABLE');
  return { job, skipped: skipBackup, alreadyRunning: result.already_running === true };
}

/**
 * The actual cron work (incremental backup + 7-day purges). The Rivet
 * RestoreCoordinator stores the durable job and Cloudflare's minute trigger
 * consumes it outside the external scheduler's short HTTP request.
 */
export async function executeCronBackup(
  env: any,
  opts: { force?: boolean; skipBackup?: boolean } = {},
): Promise<{ success: boolean; error?: string; [k: string]: unknown }> {
  const force = Boolean(opts.force);
  let backup: { ok: boolean; key?: string; error?: string; bytes?: number; r2_keys?: number; skipped?: boolean; changed_tables?: number; failure_code?: BackupFailureCode; failure_stage?: BackupFailureStage; failure_reason?: BackupFailureReason | null; failure_detail?: BackupFailureDetail | null } = {
    ok: true,
    skipped: true,
  };
  if (!opts.skipBackup) {
    backup = await runDailyBackup(env, { forceFull: false, consistent: true });
    if (!backup.ok) {
      const failureCode = safeBackupFailureCode(backup.failure_code) || 'BACKUP_SCHEDULED_JOB_FAILED';
      const failureStage = safeBackupFailureStage(backup.failure_stage) || 'unknown';
      const failureReason = safeBackupFailureReason(backup.failure_reason);
      console.error('cron_backup_fail', failureCode, failureStage, failureReason || 'no_safe_reason');
      return {
        success: false,
        error: backupFailureMessage(failureCode),
        failure_code: failureCode,
        failure_stage: failureStage,
        failure_reason: failureReason,
        failure_detail: safeBackupFailureDetail(backup.failure_detail),
      };
    }
  }
  const backupSkipped = Boolean(opts.skipBackup) || Boolean(backup.skipped);
  let purge = { deleted: 0 };
  try {
    purge = await purgeExpiredBackups(env);
  } catch {
    console.error('cron_purge_err');
  }
  let dbPurge = { purgedRows: 0 };
  if (!backupSkipped || force) {
    try {
      dbPurge = await purgeExpiredDbBackupsState(env.DB);
    } catch {
      console.error('cron_db_purge_err');
    }
  }
  // Journal purge is paused until archive reconciliation and recovery verification.
  let logsPurge = { api: 0, audit: 0 };
  if (env.DB && (!backupSkipped || force)) {
    try { logsPurge = await purgeOldLogs(env.DB); } catch { console.error('cron_logs_purge_err'); }
  }
  const skipReason: BackupSkipReason = opts.skipBackup ? 'cooldown' : backup.skipped ? 'unchanged' : null;
  console.log('cron_backup_ok', { skipped: backupSkipped, changed_tables: Number.isSafeInteger(backup.changed_tables) ? backup.changed_tables : 0 });
  return {
    success: true,
    skipped: backupSkipped,
    snapshot_written: !backupSkipped,
    skip_reason: skipReason,
    message: backupSkipped
      ? 'Aucune mutation depuis la dernière sauvegarde — purge 7 j exécutée'
      : 'Backup incrémental compressé + purge backups 7 j',
    timestamp: new Date().toISOString(),
    bytes: backup.bytes ?? null,
    changed_tables: backup.changed_tables ?? 0,
    purge_deleted: purge.deleted,
    db_purged_rows: dbPurge.purgedRows,
    logs_purged: logsPurge,
  };
}

export async function purgeExpiredBackups(env: any): Promise<{ deleted: number }> {
  if (!env.IMAGES) return { deleted: 0 };
  const nowMs = Date.now();
  const cutoff = nowMs - BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const workCutoff = nowMs - RESTORE_WORK_MAX_AGE_MS;
  let deleted = 0;

  // 1. Snapshot archives: merge the current and legacy prefixes so minimum
  // retention applies globally, not twice. Keep <=7 days and at least 2 newest.
  {
    const snaps: Array<{ key: string; uploadedMs: number }> = [];
    for (const prefix of [BACKUP_SNAPSHOT_PREFIX, LEGACY_BACKUP_SNAPSHOT_PREFIX]) {
      let cursor: string | undefined;
      do {
        const page: any = await env.IMAGES.list({ prefix, ...(cursor ? { cursor } : {}), limit: 500 });
        for (const obj of page.objects || []) {
          const key = String(obj.key || '');
          if (!isBackupSnapshotKey(key)) continue;
          const uploadedMs = obj.uploaded ? new Date(obj.uploaded).getTime() : 0;
          snaps.push({ key, uploadedMs });
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    }
    snaps.sort((a, b) => b.uploadedMs - a.uploadedMs);
    for (let i = MIN_KEEP_SNAPSHOTS; i < snaps.length; i++) {
      const snapshot = snaps[i];
      if (snapshot.uploadedMs && snapshot.uploadedMs < cutoff) {
        try { await env.IMAGES.delete(snapshot.key); deleted++; } catch { /* */ }
      }
    }
  }

  // 2. Pre-revert safety copies older than 7 days
  {
    let cursor: string | undefined;
    do {
      const page: any = await env.IMAGES.list({ prefix: 'backups/pre-revert/', ...(cursor ? { cursor } : {}), limit: 500 });
      for (const obj of page.objects || []) {
        const key = String(obj.key || '');
        const uploaded = obj.uploaded ? new Date(obj.uploaded).getTime() : 0;
        if (key.endsWith('manifest.json') || (uploaded && uploaded < cutoff)) {
          try { await env.IMAGES.delete(key); deleted++; } catch { /* */ }
        }
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }

  // 3. Stale restore-work scratch files (>24h)
  try {
    let cursor: string | undefined;
    do {
      const page: any = await env.IMAGES.list({ prefix: 'backups/restore-work/', ...(cursor ? { cursor } : {}), limit: 500 });
      for (const obj of page.objects || []) {
        const key = String(obj.key || '');
        const uploaded = obj.uploaded ? new Date(obj.uploaded).getTime() : 0;
        if (uploaded && uploaded < workCutoff) {
          try { await env.IMAGES.delete(key); deleted++; } catch { /* */ }
        }
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  } catch { /* */ }

  // 4. Clean any leftover plain manifests under backups/
  try {
    let cursor: string | undefined;
    do {
      const page: any = await env.IMAGES.list({ prefix: 'backups/', ...(cursor ? { cursor } : {}), limit: 500 });
      for (const obj of page.objects || []) {
        const key = String(obj.key || '');
        if (key.includes('manifest.json')) {
          try { await env.IMAGES.delete(key); deleted++; } catch { /* */ }
        }
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  } catch { /* */ }
  return { deleted };
}

/** Purge ephemeral DB operational/security rows older than 7 days (never business records). */
async function purgeExpiredDbBackupsState(db: D1Database | undefined): Promise<{ purgedRows: number }> {
  if (!db) return { purgedRows: 0 };
  let purgedRows = 0;
  for (const sql of [
    `DELETE FROM idempotency_keys WHERE created_at < datetime('now', '-7 days')`,
    `DELETE FROM login_attempts WHERE attempted_at < datetime('now', '-7 days')`,
  ]) {
    try {
      const res: any = await db.prepare(sql).run();
      purgedRows += Number(res?.meta?.changes ?? 0);
    } catch { /* table may not exist or use different column in minimal tests */ }
  }
  return { purgedRows };
}

async function loadBackupJson(env: any, key: string): Promise<any | null> {
  if (!env.IMAGES) return null;
  const obj = await env.IMAGES.get(key);
  if (!obj) return null;
  try {
    const buf = await obj.arrayBuffer();
    return await decryptBackupBytes(env, buf);
  } catch {
    return null;
  }
}

const SAFE_SQL_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export const ALLOWED_RESTORE_TABLES = new Set([
  'products', 'product_images', 'product_categories', 'product_units', 'product_catalog',
  'categories', 'units', 'catalog_settings',
  'clients', 'vendors',
  'invoices', 'invoice_items', 'invoice_payments', 'invoice_ubl_clearance',
  'quotes', 'bills', 'bill_items', 'bill_payments', 'purchase_orders', 'bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals',
  'receipts', 'expenses', 'bank_statement_matches', 'bank_statement_match_events', 'delivery_notes', 'delivery_note_items',
  'company_settings', 'app_config', 'app_users', 'document_counters', 'audit_log',
  'stock_locations', 'stock_levels', 'stock_movements', 'stock_location_qty', 'stock_location_revisions',
  'stock_cost_layers', 'warehouse_stock', 'warehouses',
  'mobile_actions', 'reorder_suggestions', 'auto_transfer_rules',
  'assist_audit', 'assist_approval', 'assist_prop',
  'push_tokens', 'webhooks', 'api_keys', 'idempotency_keys',
  'trusted_devices', 'webauthn_credentials',
  'login_attempts', 'ip_reputation',
]);

/** Restore tables from a snapshot payload (best-effort clear+insert per table).
 *  Uses D1 batch() in chunks so large tables do not blow Worker CPU / waitUntil limits
 *  (previous row-by-row await loop often died after product_units ~38%).
 */
export async function restoreFromBackupPayload(
  db: D1Database,
  payload: any,
  onProgress?: (info: { table: string; index: number; total: number; rows: number; message: string; progress: number }) => Promise<void> | void,
): Promise<{ tables: string[]; rows: number }> {
  const tombstones = await loadDeletedAccountTombstones(db);
  const effectivePayload = tombstones.length
    ? scrubAccountFromBackupPayload(structuredClone(payload), tombstones).payload
    : payload;
  const tables = effectivePayload?.tables && typeof effectivePayload.tables === 'object' ? effectivePayload.tables : {};
  // Lazy-created operational tables must exist before restoring their rows.
  if (Array.isArray(tables.bank_statement_matches) || Array.isArray(tables.bank_statement_match_events)) await ensureBankStatementMatchSchema(db);
  if (Array.isArray(tables.bill_receipt_operations) || Array.isArray(tables.bill_receipt_lines) || Array.isArray(tables.bill_receipt_reversals)) await ensureBillReceiptOperations(db);
  const receiptGroup = await restoreReceiptGroupIfNeeded(db, tables);
  // Prefer a stable order so progress is predictable; only allowlisted table names are permitted.
  const preferred = [
    'product_units', 'units', 'categories', 'product_categories', 'product_catalog', 'catalog_settings',
    'warehouses', 'stock_locations',
    'products', 'product_images',
    'clients', 'vendors',
    'invoices', 'invoice_items', 'invoice_payments', 'invoice_ubl_clearance',
    'quotes', 'bills', 'bill_items', 'bill_payments', 'purchase_orders', 'bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals',
    'receipts', 'expenses', 'bank_statement_matches', 'bank_statement_match_events', 'delivery_notes', 'delivery_note_items',
    'stock_levels', 'stock_movements', 'stock_location_qty', 'stock_location_revisions', 'stock_cost_layers', 'warehouse_stock',
    'company_settings', 'app_config', 'app_users', 'document_counters',
    'mobile_actions', 'reorder_suggestions', 'auto_transfer_rules',
    'assist_audit', 'assist_approval', 'assist_prop',
    'push_tokens', 'webhooks', 'api_keys', 'idempotency_keys',
    'trusted_devices', 'webauthn_credentials',
    'login_attempts', 'ip_reputation', 'audit_log',
  ];
  const allNames = Object.keys(tables).filter(
    (t) =>
      ALLOWED_RESTORE_TABLES.has(t) &&
      SAFE_SQL_IDENT_RE.test(t) &&
      Array.isArray(tables[t]) &&
      (tables[t] as any[]).length > 0,
  );
  const ordered: string[] = [];
  for (const t of preferred) if (allNames.includes(t)) ordered.push(t);
  for (const t of allNames) if (!ordered.includes(t)) ordered.push(t);

  const total = Math.max(1, ordered.length);
  const restored: string[] = receiptGroup ? [...receiptGroup.tables] : [];
  let rows = receiptGroup?.rows || 0;
  let index = 0;
  for (const table of ordered) {
    index += 1;
    if (receiptGroup?.tables.includes(table)) continue;
    const data = tables[table] as any[];
    if (!Array.isArray(data) || !data.length) continue;
    const sample = data[0];
    if (!sample || typeof sample !== 'object') continue;
    const rawCols = Object.keys(sample).filter(
      (c) => SAFE_SQL_IDENT_RE.test(c) && c !== '__proto__' && c !== 'constructor' && c !== 'prototype',
    );
    if (!rawCols.length) continue;
    // Skip columns that are pure SQLite rowid aliases if present oddly
    const label = tableLabelFr(table);
    const basePct = Math.min(92, Math.round(20 + (index / total) * 72));
    if (onProgress) {
      try {
        await onProgress({
          table, index, total, rows,
          message: `Restauration « ${label} » (${index}/${total})…`,
          progress: basePct,
        });
      } catch { /* progress must not abort restore */ }
    }

    // Merge mode: do not wipe table — INSERT OR IGNORE skips existing PKs (faster, safer re-run).
    // Verify table exists and intersect columns with real schema via PRAGMA table_info.
    let cols: string[] = [];
    try {
      const info = await db.prepare(`PRAGMA table_info(${table})`).all();
      const realCols = new Set(
        ((info?.results || []) as any[]).map((r) => String(r?.name || '')).filter(Boolean),
      );
      cols = rawCols.filter((c) => realCols.has(c));
      if (!realCols.size || !cols.length) {
        if (onProgress) {
          try {
            await onProgress({
              table, index, total, rows,
              message: `« ${label} » ignoré (table absente)`,
              progress: basePct,
            });
          } catch { /* */ }
        }
        continue;
      }
    } catch {
      if (onProgress) {
        try {
          await onProgress({
            table, index, total, rows,
            message: `« ${label} » ignoré (table absente)`,
            progress: basePct,
          });
        } catch { /* */ }
      }
      continue;
    }

    const colList = cols.join(', ');
    const nCols = cols.length;
    // D1 max ~100 bound params/query → pack as many rows as fit per statement
    const rowsPerStmt = Math.max(1, Math.min(20, Math.floor(100 / Math.max(1, nCols))));
    // Batch of multi-row statements (fewer round-trips)
    const STMT_BATCH = 40;
    let tableRows = 0;

    try {
      // Optional: defer FK checks for speed/safety during bulk merge
      try { await db.prepare('PRAGMA defer_foreign_keys = true').run(); } catch { /* */ }

      for (let i = 0; i < data.length; i += rowsPerStmt * STMT_BATCH) {
        const stmts: D1PreparedStatement[] = [];
        const outerEnd = Math.min(data.length, i + rowsPerStmt * STMT_BATCH);
        for (let j = i; j < outerEnd; j += rowsPerStmt) {
          const slice = data.slice(j, Math.min(j + rowsPerStmt, outerEnd));
          if (!slice.length) continue;
          const valueGroups: string[] = [];
          const vals: any[] = [];
          for (const row of slice) {
            valueGroups.push(`(${cols.map(() => '?').join(',')})`);
            for (const c of cols) {
              const v = row[c];
              vals.push(v === undefined ? null : v);
            }
          }
          try {
            const sql = `INSERT OR IGNORE INTO ${table} (${colList}) VALUES ${valueGroups.join(',')}`;
            stmts.push(db.prepare(sql).bind(...vals));
          } catch {
            /* skip malformed multi-row build */
          }
        }
        if (!stmts.length) continue;
        try {
          const results = await db.batch(stmts);
          for (const r of results) {
            // meta.changes is rows actually inserted (OR IGNORE skips = 0)
            const ch = Number((r as any)?.meta?.changes ?? 0);
            if (ch > 0) {
              tableRows += ch;
              rows += ch;
            } else {
              // still advance progress for ignored rows
              tableRows += 1;
              rows += 1;
            }
          }
        } catch {
          // Fallback: one-by-one for this range if multi-row batch fails
          for (let k = i; k < outerEnd; k++) {
            const row = data[k];
            try {
              const singleVals = cols.map((c) => (row[c] === undefined ? null : row[c]));
              const singleSql = `INSERT OR IGNORE INTO ${table} (${colList}) VALUES (${cols.map(() => '?').join(',')})`;
              await db.prepare(singleSql).bind(...singleVals).run();
              tableRows++;
              rows++;
            } catch { /* skip bad row */ }
          }
        }
        // Mid-table progress so UI does not freeze on large tables
        if (data.length > rowsPerStmt && onProgress && outerEnd < data.length) {
          const frac = Math.min(1, outerEnd / data.length);
          try {
            await onProgress({
              table, index, total, rows,
              message: `Restauration « ${label} »… ${outerEnd}/${data.length}`,
              progress: Math.min(94, basePct + Math.round(frac * 2)),
            });
          } catch { /* */ }
        }
      }
      try { await db.prepare('PRAGMA defer_foreign_keys = false').run(); } catch { /* */ }
      restored.push(table);
      if (onProgress) {
        try {
          await onProgress({
            table, index, total, rows,
            message: `« ${label} » restauré (${tableRows} lignes)`,
            progress: Math.min(96, basePct + 2),
          });
        } catch { /* */ }
      }
    } catch {
      // Whole table failed — continue with remaining tables
      if (onProgress) {
        try {
          await onProgress({
            table, index, total, rows,
            message: `« ${label} » partiel/erreur — suite…`,
            progress: basePct,
          });
        } catch { /* */ }
      }
    }
  }
  return { tables: restored, rows };
}

function tableLabelFr(table: string): string {
  const map: Record<string, string> = {
    products: 'Produits',
    clients: 'Clients',
    vendors: 'Fournisseurs',
    invoices: 'Factures',
    invoice_lines: 'Lignes de facture',
    quotes: 'Devis',
    quote_lines: 'Lignes de devis',
    payments: 'Paiements',
    bills: 'Achats',
    bill_lines: 'Lignes d’achat',
    stock_moves: 'Mouvements de stock',
    users: 'Utilisateurs',
    app_config: 'Configuration',
    settings: 'Paramètres',
    expenses: 'Dépenses',
    locations: 'Entrepôts',
    categories: 'Catégories',
    audit_log: 'Journal d’audit',
    assist_audit: 'Audit agent',
  };
  return map[table] || table;
}


export function makeVerifyBackupAccess(
  requireOwner: BackupRouteDeps['requireOwner'],
  hmacSha256Hex: BackupRouteDeps['hmacSha256Hex'],
) {
  return async function verifyBackupAccess(
    c: any,
    opts?: { requireBackupToken?: boolean },
  ): Promise<{ ok: true; username: string } | { ok: false; response: Response }> {
    const owner = requireOwner(c);
    if (!owner.ok) return owner;

    const requireToken = opts?.requireBackupToken !== false;
    if (!requireToken) {
      return { ok: true, username: owner.username };
    }

    const token = backupTokenFromRequest(c);
    const expected = String((c.env as any).ADMIN_BACKUP_TOKEN || '').trim();
    if (!expected) {
      return { ok: true, username: owner.username };
    }
    if (!token || token !== expected) {
      return {
        ok: false,
        response: c.json({
          success: false,
          error: 'Jeton X-Admin-Backup-Token invalide ou manquant. (wrangler secret put ADMIN_BACKUP_TOKEN)',
          code: 'BACKUP_TOKEN_INVALID',
        }, 403),
      };
    }

    const sig = String(c.req.header('X-Backup-Signature') || '').trim().toLowerCase();
    const ts = String(c.req.header('X-Backup-Timestamp') || '').trim();
    if (sig || ts) {
      if (!ts || !sig) {
        return {
          ok: false,
          response: c.json({ success: false, error: 'Signature HMAC incomplète.', code: 'BACKUP_HMAC_INCOMPLETE' }, 403),
        };
      }
      const age = Math.abs(Date.now() - Number(ts));
      if (!Number.isFinite(Number(ts)) || age > 5 * 60 * 1000) {
        return {
          ok: false,
          response: c.json({ success: false, error: 'Horodatage HMAC expiré (>5 min).', code: 'BACKUP_HMAC_EXPIRED' }, 403),
        };
      }
      const path = new URL(c.req.url).pathname;
      const msg = `${ts}.${c.req.method.toUpperCase()}.${path}`;
      const expectSig = await hmacSha256Hex(expected, msg);
      if (expectSig !== sig) {
        return {
          ok: false,
          response: c.json({ success: false, error: 'Signature HMAC invalide.', code: 'BACKUP_HMAC_INVALID' }, 403),
        };
      }
    }

    return { ok: true, username: owner.username };
  };
}

export function registerBackupRoutes(app: Hono<any>, deps: BackupRouteDeps): void {
  const { requireOwner, hmacSha256Hex, writeAudit, purgeAgentConversationsOlderThan } = deps;
  const verifyBackupAccess = makeVerifyBackupAccess(requireOwner, hmacSha256Hex);
  const coordinatorFor = (env: any): RestoreCoordinatorActor | null => {
    try { return deps.createRestoreCoordinator?.(env) || createRestoreCoordinatorActor(env); }
    catch { return null; }
  };
  const coordinatorStatus = async (env: any, request?: { restore_id?: string; backup_id?: string }) => {
    const actor = coordinatorFor(env);
    if (!actor) throw new Error('RIVET_RESTORE_COORDINATOR_UNAVAILABLE');
    return boundedCoordinatorCall(actor.status(request));
  };
  

  // Informational only: a held gate may be an active backup or an uncertain
  // prior write. Its age alone is never evidence that it is safe to clear.
  app.get('/api/admin/backups/publication-status', async (c) => {
    const gate = await verifyBackupAccess(c, { requireBackupToken: false });
    if (!gate.ok) return gate.response;
    try {
      const table = await c.env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='backup_publication_gate'").first();
      if (!table) return c.json({ success: true, data: { held: false, started_at: null } });
      const row = await c.env.DB.prepare('SELECT started_at FROM backup_publication_gate WHERE slot=1').first() as { started_at?: unknown } | null;
      if (row && typeof row.started_at !== 'string') throw new Error('invalid gate');
      return c.json({ success: true, data: { held: !!row, started_at: row?.started_at || null } });
    } catch {
      return c.json({ success: false, code: 'BACKUP_PUBLICATION_STATUS_UNAVAILABLE' }, 503);
    }
  });

  app.post('/api/admin/backup-now', async (c) => {
    const gate = await verifyBackupAccess(c, { requireBackupToken: false });
    if (!gate.ok) return gate.response;
    const startedAt = new Date().toISOString();
    const result = await runDailyBackup(c.env, { forceFull: true, consistent: true });
    const finishedAt = new Date().toISOString();
    await recordBackupRunHistory(c.env.DB, {
      source: 'synchronous', startedAt, finishedAt, success: result.ok, cooldown: false,
      result: {
        changed_tables: result.changed_tables,
        bytes: result.bytes,
        skipped: result.skipped,
        failure_code: safeBackupFailureCode(result.failure_code),
        failure_stage: safeBackupFailureStage(result.failure_stage),
        failure_reason: safeBackupFailureReason(result.failure_reason),
      },
    });
    if (!result.ok) return c.json({
      success: false,
      code: safeBackupFailureCode(result.failure_code) || 'BACKUP_SCHEDULED_JOB_FAILED',
      failure_stage: safeBackupFailureStage(result.failure_stage),
      failure_reason: safeBackupFailureReason(result.failure_reason),
      failure_detail: safeBackupFailureDetail(result.failure_detail),
      error: backupFailureMessage(result.failure_code),
    }, 500);
    // Background: purge old backups without blocking the response
    try {
      enqueue(c.executionCtx as any, async () => {
        await purgeExpiredBackups(c.env);
      });
    } catch { /* */ }
    return c.json({ success: true, data: { bytes: result.bytes ?? null, r2_keys: result.r2_keys ?? null, changed_tables: result.changed_tables ?? 0 }, message: 'Sauvegarde créée.' });
  });
  
  app.get('/api/admin/backup-status', async (c) => {
    const gate = await verifyBackupAccess(c, { requireBackupToken: false });
    if (!gate.ok) return gate.response;
    c.header('Cache-Control', 'private, no-store');
    try {
      if (!c.env.IMAGES) throw new Error('R2 unavailable');
      const obj = await c.env.IMAGES.head('backups/latest.abk');
      const lastCheckedAt = await lastBackupRunAt(c.env);
      const meta = ((obj as any)?.customMetadata || {}) as Record<string, string>;
      // Job details are deliberately limited: errors may contain private paths or data.
      let cronStatus: 'available' | 'unavailable' = 'unavailable';
      let cronJob: {
        id: string;
        status: string;
        queued_at: string | null;
        started_at: string | null;
        finished_at: string | null;
        attempts: number;
        skipped: boolean | null;
        snapshot_written: boolean | null;
        bytes: number | null;
        changed_tables: number | null;
        failure_code: BackupFailureCode | null;
        failure_stage: BackupFailureStage | null;
        failure_reason: BackupFailureReason | null;
        failure_detail: BackupFailureDetail | null;
        skip_reason: BackupSkipReason;
      } | null = null;
      try {
        const { backup: job } = await coordinatorStatus(c.env);
        if (job === null) cronStatus = 'available';
        if (job && ['queued', 'running', 'ok', 'failed'].includes(job.status)) {
          cronStatus = 'available';
          const jobResult = job.result || {};
          const snapshotWritten = typeof jobResult.snapshot_written === 'boolean'
            ? jobResult.snapshot_written
            : job.status === 'ok' && jobResult.success === true && jobResult.skipped !== true && typeof jobResult.backup_id === 'string'
              ? true : null;
          const skipReason = job.skip_reason === 'cooldown' || job.skip_reason === 'unchanged'
            ? job.skip_reason
            : jobResult.skip_reason === 'cooldown' || jobResult.skip_reason === 'unchanged'
              ? jobResult.skip_reason
              : job.skip_backup ? 'cooldown' : null;
          const failureCode = job.status === 'failed'
            ? safeBackupFailureCode(job.failure_code) || safeBackupFailureCode(job.error) || 'BACKUP_SCHEDULED_JOB_FAILED'
            : null;
          const failureReason = job.status === 'failed' ? safeBackupFailureReason(jobResult.failure_reason) : null;
          cronJob = {
            id: job.id,
            status: job.status,
            queued_at: job.queued_at || null,
            started_at: job.started_at || null,
            finished_at: job.finished_at || null,
            attempts: Number.isSafeInteger(job.attempts) && Number(job.attempts) >= 0 ? Number(job.attempts) : 0,
            skipped: typeof jobResult.skipped === 'boolean' ? jobResult.skipped : typeof job.skip_backup === 'boolean' ? job.skip_backup : null,
            snapshot_written: snapshotWritten,
            bytes: typeof jobResult.bytes === 'number' && Number.isSafeInteger(jobResult.bytes) && jobResult.bytes >= 0 ? jobResult.bytes : null,
            changed_tables: typeof jobResult.changed_tables === 'number' && Number.isSafeInteger(jobResult.changed_tables) && jobResult.changed_tables >= 0 ? jobResult.changed_tables : null,
            failure_code: failureCode,
            failure_stage: job.status === 'failed' ? safeBackupFailureStage(job.failure_stage) || safeBackupFailureStage(jobResult.failure_stage) : null,
            failure_reason: failureReason,
            failure_detail: job.status === 'failed' ? safeBackupFailureDetail(jobResult.failure_detail) : null,
            skip_reason: skipReason,
          };
        }
      } catch { /* unknown, not a successful job */ }
      return c.json({
        success: true,
        data: {
          has_latest: !!obj,
          last_checked: lastCheckedAt ? new Date(lastCheckedAt).toISOString() : null,
          cron_status: cronStatus,
          cron_job: cronJob,
          uploaded: (obj as any)?.uploaded?.toString?.() || null,
          size: (obj as any)?.size || null,
          raw_size: meta.raw_bytes ? Number(meta.raw_bytes) : null,
          fmt: meta.fmt || null,
          sha256: meta.sha256 || null,
          tables_count: meta.tables_count ? Number(meta.tables_count) : null,
          total_rows: meta.total_rows ? Number(meta.total_rows) : null,
        },
      });
    } catch {
      return c.json({ success: false, error: 'Statut des sauvegardes indisponible.' }, 503);
    }
  });
  
  /** Owner-only read surface for the sanitized history shown in Settings. */
  app.get('/api/admin/backup-history', async (c) => {
    const gate = await verifyBackupAccess(c, { requireBackupToken: false });
    if (!gate.ok) return gate.response;
    c.header('Cache-Control', 'private, no-store');
    try {
      return c.json({ success: true, ...(await readBackupRunHistory(c.env.DB)) });
    } catch {
      return c.json({ success: false, code: 'BACKUP_HISTORY_UNAVAILABLE', error: 'Historique des sauvegardes indisponible.' }, 503);
    }
  });

  app.get('/api/admin/backups', async (c) => {
    const gate = await verifyBackupAccess(c, { requireBackupToken: false });
    if (!gate.ok) return gate.response;
    c.header('Cache-Control', 'private, no-store');
    if (!c.env.IMAGES) return c.json({ success: false, code: 'BACKUP_R2_LIST_UNAVAILABLE', error: 'R2 indisponible.' }, 503);
    try {
      const items: Array<{ key: string; size?: number; uploaded: string | null }> = [];
      let cursor: string | undefined;
      const seenCursors = new Set<string>();
      let pages = 0;
      do {
        if (++pages > 100) throw new Error('incomplete_listing');
        const page: any = await c.env.IMAGES.list({ prefix: 'backups/', ...(cursor ? { cursor } : {}), limit: 200 });
        if (!page || !Array.isArray(page.objects)) throw new Error('invalid_listing');
        for (const obj of page.objects) {
          const key = String(obj?.key || '');
          // Include current and legacy snapshot archives + latest pointer;
          // pre-revert safety copies remain hidden from restore selection.
          if (key !== 'backups/latest.abk' && !isBackupSnapshotKey(key)) continue;
          const uploadedMs = obj.uploaded ? new Date(obj.uploaded).getTime() : NaN;
          items.push({ key, size: typeof obj.size === 'number' && Number.isSafeInteger(obj.size) && obj.size >= 0 ? obj.size : undefined,
            uploaded: Number.isFinite(uploadedMs) ? new Date(uploadedMs).toISOString() : null });
        }
        if (page.truncated) {
          const next = typeof page.cursor === 'string' ? page.cursor : '';
          if (!next || seenCursors.has(next)) throw new Error('incomplete_listing');
          seenCursors.add(next);
          cursor = next;
        } else cursor = undefined;
      } while (cursor);

      // Confirm the latest pointer separately; a failed HEAD must never look
      // like a complete empty listing in Settings.
      const latest = await c.env.IMAGES.head('backups/latest.abk');
      if (latest && !items.some(item => item.key === 'backups/latest.abk')) {
        const uploadedMs = latest.uploaded ? new Date(latest.uploaded).getTime() : NaN;
        items.unshift({ key: 'backups/latest.abk',
          size: typeof latest.size === 'number' && Number.isSafeInteger(latest.size) && latest.size >= 0 ? latest.size : undefined,
          uploaded: Number.isFinite(uploadedMs) ? new Date(uploadedMs).toISOString() : null });
      }
      items.sort((a, b) => {
        if (a.key === 'backups/latest.abk') return -1;
        if (b.key === 'backups/latest.abk') return 1;
        return String(b.uploaded || '').localeCompare(String(a.uploaded || ''));
      });
      const limit = 100;
      return c.json({ success: true, data: items.slice(0, limit), total: items.length, limit, truncated: items.length > limit, complete: true });
    } catch {
      return c.json({ success: false, code: 'BACKUP_R2_LIST_UNAVAILABLE', error: 'La liste R2 est indisponible ou incomplète.' }, 503);
    }
  });
  
  /** Download backup binary (.abk) or JSON via API only (never public R2 URL). */
  app.get('/api/admin/backups/download', async (c) => {
    const gate = await verifyBackupAccess(c);
    if (!gate.ok) return gate.response;
    const key = String(c.req.query('key') || 'backups/latest.abk').trim();
    if (!key.startsWith('backups/') || key.includes('..')) {
      return c.json({ success: false, error: 'Clé invalide', code: 'BAD_KEY' }, 400);
    }
    const obj = await c.env.IMAGES.get(key);
    if (!obj) return c.json({ success: false, error: 'Sauvegarde introuvable' }, 404);
    const isBinary = key.endsWith('.abk');
    const body = isBinary ? await obj.arrayBuffer() : await obj.text();
    const filename = (key.split('/').pop() || 'backup.abk').replace(/[^A-Za-z0-9._-]/g, '_');
    return new Response(body, {
      headers: {
        'Content-Type': isBinary ? 'application/octet-stream' : 'application/json',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
  
  
  async function setRestoreJob(
    env: any,
    job: Partial<RestoreJobState> & { id: string; status: string },
    mode?: 'reserve' | 'update' | 'start',
  ): Promise<boolean> {
    const coordinator = coordinatorFor(env);
    if (!coordinator) return false;
    try {
      const patch = job as RestoreJobState;
      const result = mode === 'reserve'
        ? await boundedCoordinatorCall(coordinator.reserveRestore(patch))
        : mode === 'start'
          ? await boundedCoordinatorCall(coordinator.startRestore({ id: job.id, patch }))
          : await boundedCoordinatorCall(coordinator.updateRestore({ id: job.id, patch }));
      if (result.ok !== true) return false;
      const persisted = result.data || job;
      try {
        if (env.CACHE) {
          await env.CACHE.put(`restore_job:${job.id}`, JSON.stringify(persisted), { expirationTtl: 3600 * 6 });
          await env.CACHE.put('restore_job:latest', job.id, { expirationTtl: 3600 * 6 });
        }
      } catch { /* Rivet is authoritative; cache is only a read fallback. */ }
      return true;
    } catch { return false; }
  }

  async function getRestoreJob(env: any, id?: string): Promise<any | null> {
    try {
      const coordinator = coordinatorFor(env);
      if (coordinator) {
        try {
          const status = await boundedCoordinatorCall(coordinator.status(id ? { restore_id: id } : undefined));
          const job = status.restore;
          if (job && (!id || job.id === id)) {
            const uncertain = env.CACHE && !job.start && await env.CACHE.get(`restore_handoff_uncertain:${job.id}`);
            return uncertain ? { ...job, handoff_uncertain: true, message: 'Démarrage incertain : vérifiez le job et les données avant de réessayer.' } : job;
          }
          if (!id || !status.restore) return null;
        } catch { /* use the short-lived cache only for read availability */ }
      }
      const jid = id || (env.CACHE ? (await env.CACHE.get('restore_job:latest')) || '' : '');
      if (env.CACHE && jid) {
        const raw = await env.CACHE.get(`restore_job:${jid}`);
        if (raw) {
          try {
            const job = JSON.parse(raw);
            if (!job || typeof job !== 'object' || (id && job.id !== id)) return null;
            const uncertain = !job.start && await env.CACHE.get(`restore_handoff_uncertain:${jid}`);
            return uncertain ? { ...job, handoff_uncertain: true, message: 'Démarrage incertain : vérifiez le job et les données avant de réessayer.' } : job;
          } catch { /* */ }
        }
      }
      return null;
    } catch { return null; }
  }
  
  
  app.get('/api/admin/backups/restore-status', async (c) => {
    const gate = await verifyBackupAccess(c, { requireBackupToken: false });
    if (!gate.ok) return gate.response;
    const id = String(c.req.query('id') || '').trim();
    let job = await getRestoreJob(c.env, id || undefined);
    // Rivet owns reservation expiry and execution leases. Do not infer failure
    // from a long wall-clock age: commit-marker recovery must run first.
    return c.json({ success: true, data: job });
  });
  
  /** Force-end a stuck restore job (e.g. R2 file deleted, isolate recycled). */
  app.post('/api/admin/backups/restore-cancel', async (c) => {
    const gate = await verifyBackupAccess(c, { requireBackupToken: false });
    if (!gate.ok) return gate.response;
    const body = await c.req.json().catch(() => ({}));
    const id = String(body.id || c.req.query('id') || '').trim();
    const existing = await getRestoreJob(c.env, id || undefined);
    const jobId = id || existing?.id || 'unknown';
    const coordinator = coordinatorFor(c.env);
    if (!coordinator) return c.json({ success: false, code: 'RESTORE_CANCEL_UNCERTAIN', error: 'Annulation incertaine. Vérifiez le statut.' }, 503);
    let cancelled: Awaited<ReturnType<RestoreCoordinatorActor['cancelRestore']>>;
    try {
      cancelled = await boundedCoordinatorCall(coordinator.cancelRestore({
        id: jobId,
        message: body.message || 'Restauration annulée — source supprimée ou job interrompu. Vous pouvez réessayer.',
      }));
    } catch {
      return c.json({ success: false, code: 'RESTORE_CANCEL_UNCERTAIN', error: 'Annulation incertaine. Vérifiez le statut.' }, 503);
    }
    if (cancelled.ok !== true || !cancelled.data) return c.json({ success: false, code: 'RESTORE_NOT_CANCELLABLE', error: 'La restauration est terminée ou ne peut pas être annulée.' }, 409);
    try {
      if (c.env.CACHE) {
        await c.env.CACHE.put(`restore_job:${jobId}`, JSON.stringify(cancelled.data), { expirationTtl: 3600 * 6 });
        await c.env.CACHE.put('restore_job:latest', jobId, { expirationTtl: 3600 * 6 });
      }
    } catch { /* Rivet is authoritative. */ }
    try { if (c.env.IMAGES && existing?.work_key) await c.env.IMAGES.delete(existing.work_key); } catch { /* */ }
    return c.json({
      success: true,
      message: 'Job de restauration terminé / annulé',
      data: { id: jobId, status: 'failed' },
    });
  });
  
  app.post('/api/admin/backups/restore', async (c) => {
    // Owner session — returns job_id immediately; work continues via waitUntil so UI can poll progress.
    const gate = await verifyBackupAccess(c, { requireBackupToken: false });
    if (!gate.ok) return gate.response;
    const body = await c.req.json().catch(() => ({}));
    const key = String(body.key || c.req.query('key') || '').trim();
    const inline = body.payload && typeof body.payload === 'object' ? body.payload : null;
    const scope = body.scope === undefined ? 'full' : body.scope;
    if (scope !== 'full' && scope !== 'business_preserving_security') {
      return c.json({ success: false, code: 'RESTORE_SCOPE_INVALID', error: 'Périmètre de restauration invalide.' }, 400);
    }
    const abkB64 = typeof body.abk_base64 === 'string' ? body.abk_base64.trim() : '';
    const jobId = `rj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const started = new Date().toISOString();
    const env = c.env;
    const username = gate.username;
    const ip = c.req.header('cf-connecting-ip') || '';
  
    if (!inline && !abkB64 && (!key.startsWith('backups/') || key.includes('..'))) {
      return c.json({ success: false, error: 'Clé R2 invalide ou payload manquant', code: 'BAD_KEY' }, 400);
    }
  
    // The legacy merge fallback can partially apply rows while reporting
    // success. Refuse before creating a job or touching backup data instead.
    const coordinator = coordinatorFor(env);
    if (!coordinator) {
      return c.json({ success: false, code: 'RESTORE_COORDINATOR_REQUIRED', error: 'Le coordinateur Rivet de restauration est indisponible.' }, 503);
    }

    const setManagedRestoreJob = async (job: Parameters<typeof setRestoreJob>[1], mode: 'reserve' | 'update' | 'start' = 'update') => {
      const accepted = await setRestoreJob(env, job, mode);
      if (!accepted && mode === 'update') throw new Error('RESTORE_COORDINATOR_UNAVAILABLE');
      return accepted;
    };
    let reserved = await setManagedRestoreJob({
      id: jobId, status: 'running', message: 'Vérification des droits et du jeton…', progress: 5,
      source_key: key || 'upload', started_at: started,
    }, 'reserve');
    if (!reserved) {
      // The reserve action may have committed even if its response was lost.
      // Resume only our own unstarted reservation; never adopt another job.
      try {
        const status = await boundedCoordinatorCall(coordinator.status({ restore_id: jobId }));
        const job = status.restore;
        reserved = job?.id === jobId && job.reservation_required === true && !job.start && !job.commit_started && !job.cancel &&
          (job.status === 'running' || job.status === 'pending');
      } catch { /* outcome remains uncertain */ }
      if (!reserved) return c.json({ success: false, code: 'RESTORE_BUSY_OR_UNCERTAIN', error: 'Une restauration est déjà active ou son état est incertain.', job_id: jobId }, 409);
    }
  
    const runRestore = async () => {
      let safetyKey: string | null = null;
      let safetySha256: string | undefined;
      try {
        // Read the requested source before creating a separate safety copy.
        await setManagedRestoreJob({
          id: jobId, status: 'running', message: 'Lecture et déchiffrement du snapshot…', progress: 8,
          source_key: key || 'upload', started_at: started,
        });
        let payload: any = null;
        if (abkB64) {
          try {
            const bin = Uint8Array.from(atob(abkB64), (ch) => ch.charCodeAt(0));
            payload = await decryptBackupBytes(env, bin);
          } catch {
            payload = null;
          }
        } else if (inline) {
          if (inline.tables) payload = inline;
          else if (inline.fmt === 'atlas-backup-enc' || inline.ciphertext) {
            try {
              payload = await decryptBackupBody(env, JSON.stringify(inline));
            } catch { payload = null; }
          } else payload = inline;
        } else if (key) {
          payload = await loadBackupJson(env, key);
        }
  
        if (!payload || typeof payload !== 'object') {
          await setManagedRestoreJob({
            id: jobId, status: 'failed',
            message: 'Snapshot illisible ou vide',
            error: 'BACKUP_INVALID', progress: 100, started_at: started, finished_at: new Date().toISOString(),
            source_key: key || 'upload', safety_key: safetyKey,
          });
          return;
        }
  
        const isAtlas =
          payload.app === 'atlas-commerce' ||
          payload.version === 2 ||
          payload.version === 1 ||
          (payload.exported_at && typeof payload.tables === 'object');
        shadowBackupCompatibility(env, payload, Boolean(isAtlas));
        if (!isAtlas) {
          await setManagedRestoreJob({
            id: jobId, status: 'failed', message: 'Fichier non compatible (pas une sauvegarde Atlas)',
            error: 'BACKUP_INCOMPATIBLE', progress: 100, started_at: started, finished_at: new Date().toISOString(),
            source_key: key || 'upload', safety_key: safetyKey,
          });
          return;
        }
        const tombstones = await loadDeletedAccountTombstones(env.DB);
        if (tombstones.length) {
          scrubAccountFromBackupPayload(payload, tombstones, env);
        }
  
        const preferred = [
          'product_units', 'units', 'categories', 'product_categories', 'product_catalog', 'catalog_settings',
          'warehouses', 'stock_locations',
          'products', 'product_images',
          'clients', 'vendors',
          'invoices', 'invoice_items', 'invoice_payments', 'invoice_ubl_clearance',
          'quotes', 'bills', 'bill_items', 'bill_payments', 'purchase_orders', 'bill_receipt_operations', 'bill_receipt_lines', 'bill_receipt_reversals',
          'receipts', 'expenses', 'bank_statement_matches', 'bank_statement_match_events', 'delivery_notes', 'delivery_note_items',
          'stock_levels', 'stock_movements', 'stock_location_qty', 'stock_location_revisions', 'stock_cost_layers', 'warehouse_stock',
          'company_settings', 'app_config', 'app_users', 'document_counters',
          'mobile_actions', 'reorder_suggestions', 'auto_transfer_rules',
          'assist_audit', 'assist_approval', 'assist_prop',
          'push_tokens', 'webhooks', 'api_keys', 'idempotency_keys',
          'trusted_devices', 'webauthn_credentials',
          'login_attempts', 'ip_reputation', 'audit_log',
        ];
        // Backups explicitly mark tables absent at capture with this sentinel.
        // Do not accept arbitrary malformed objects as absent tables.
        const unavailableTables: string[] = [];
        if (scope === 'business_preserving_security') {
          if (!payload.tables || typeof payload.tables !== 'object' || Array.isArray(payload.tables)) throw new Error('RESTORE_INVALID_TABLE');
          for (const t of Object.keys(payload.tables)) {
            if (!ALLOWED_RESTORE_TABLES.has(t) || Array.isArray(payload.tables[t])) continue;
            const value = payload.tables[t];
            const validSentinel = !!value && typeof value === 'object' && Object.keys(value).length === 1 && value.error === 'table_missing_or_skip';
            shadowAbsentTableSentinel(env, value, validSentinel);
            if (!validSentinel) throw new Error('RESTORE_INVALID_TABLE');
            unavailableTables.push(t);
          }
          // An older or partial payload may omit known tables entirely. Treat
          // them like absent-at-backup tables, never as an implicit selection.
          for (const t of ALLOWED_RESTORE_TABLES) {
            if (!Object.hasOwn(payload.tables, t)) unavailableTables.push(t);
          }
        }
        const allNames = Object.keys(payload.tables || {}).filter(
          (tn) =>
            ALLOWED_RESTORE_TABLES.has(tn) &&
            SAFE_SQL_IDENT_RE.test(tn) &&
            Array.isArray(payload.tables[tn]),
        );
        // This partial restore is opt-in. Never silently reinterpret a full
        // restore as success while omitting account, credential or audit rows.
        const preservedTables = scope === 'business_preserving_security'
          ? allNames.filter(t => SECURITY_SENSITIVE_TABLES.has(t) || ACCOUNT_SCRUB_TABLES.has(t))
          : [];
        const selectedNames = allNames.filter(t => !preservedTables.includes(t));
        shadowRestoreTableFilter(env, payload.tables || {}, ALLOWED_RESTORE_TABLES, scope === 'business_preserving_security', SECURITY_SENSITIVE_TABLES, ACCOUNT_SCRUB_TABLES, selectedNames, preservedTables);
        const absentBusinessTables = unavailableTables.filter(t => !SECURITY_SENSITIVE_TABLES.has(t) && !ACCOUNT_SCRUB_TABLES.has(t));
        const tableOrder: string[] = [];
        for (const t of preferred) if (selectedNames.includes(t)) tableOrder.push(t);
        for (const t of selectedNames) if (!tableOrder.includes(t)) tableOrder.push(t);
        shadowBackupRestoreOrder(env, selectedNames, preferred, tableOrder);
  
        if (!tableOrder.length) {
          await setManagedRestoreJob({
            id: jobId, status: 'failed', message: 'Aucune table exploitable dans le snapshot',
            error: 'BACKUP_EMPTY', progress: 100, started_at: started, finished_at: new Date().toISOString(),
            source_key: key || 'upload', safety_key: safetyKey,
          });
          return;
        }
  
        // Do not persist account or credential rows in a work object that the
        // atomic replacement will refuse anyway. Partial scope explicitly
        // excludes them; full scope must fail as a whole.
        if (tableOrder.some(t => SECURITY_SENSITIVE_TABLES.has(t))) throw new Error('RESTORE_SECURITY_TABLE_BLOCKED');
        if (tableOrder.some(t => ACCOUNT_SCRUB_TABLES.has(t))) throw new Error('RESTORE_SAFETY_SNAPSHOT_INVALID');

        // Persist selected tables as encrypted, job-bound temporary work in R2.
        const workKey = `backups/restore-work/${jobId}.abk`;
        if (!env.IMAGES) {
          await setManagedRestoreJob({
            id: jobId, status: 'failed', message: 'R2 indisponible pour le travail de restauration',
            error: 'NO_R2', progress: 100, started_at: started, finished_at: new Date().toISOString(),
          });
          return;
        }
        const selectedTables = Object.fromEntries(tableOrder.map(t => [t, payload.tables[t]]));
        // Payloads or live data beyond the bounded single-request limit use the
        // staged mode. It still publishes in one transaction and captures its
        // pre-image there, instead of a separate bounded safety backup.
        const restoreMode: 'atomic' | 'staged' = !fitsAtomicRestoreSize(tableOrder, selectedTables) || await liveRestoreRowsExceed(env.DB, ATOMIC_MAX_ROWS) ? 'staged' : 'atomic';
        await setManagedRestoreJob({
          id: jobId, status: 'running', message: restoreMode === 'staged' ? 'Vérification de la restauration par étapes…' : 'Création du point de sécurité…', progress: 15,
          source_key: key || 'upload', started_at: started,
        });
        if (restoreMode === 'staged') {
          assertStagedRestoreSize(tableOrder, selectedTables);
          if (!await backupCryptoKey(env)) throw new Error('RESTORE_SAFETY_EXPORT_FAILED');
        } else {
          // Capture a bounded D1 recovery copy; writes after capture are not fenced.
          const safety = await createPreRestoreBackupEvidence(env, username);
          safetyKey = safety.key;
          safetySha256 = safety.sha256;
        }
        const encryptedWork = await encryptRestoreWork(env, jobId, selectedTables, payload.exported_at);
        await env.IMAGES.put(workKey, encryptedWork, {
          httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'private, no-store' },
          customMetadata: { type: 'restore_work', job: jobId },
        });
  
        const startPatch: Partial<RestoreJobState> & { id: string; status: string } = {
          id: jobId,
          status: 'running',
          message: `En attente du Worker de restauration — ${tableOrder.length} tables…`,
          progress: 22,
          source_key: key || 'upload',
          safety_key: safetyKey,
          safety_sha256: safetySha256,
          started_at: started,
          work_key: workKey,
          table_index: 0,
          table_order: tableOrder,
          tables: [],
          rows: 0,
          restore_mode: restoreMode,
          restore_scope: scope,
          preserved_tables: preservedTables,
          unavailable_tables: unavailableTables,
          absent_business_tables: absentBusinessTables,
        };
        let startAccepted = await setManagedRestoreJob(startPatch, 'start');
        if (!startAccepted) {
          // A response may be lost after the Actor accepted the start. Read the
          // same reservation and retry only this idempotent start transition.
          try {
            const status = await boundedCoordinatorCall(coordinator.status({ restore_id: jobId }));
            const current = status.restore;
            if (current?.id === jobId && current.reservation_required && !current.commit_started && !current.cancel &&
                ['running', 'pending'].includes(current.status)) {
              startAccepted = current.start === true || await setManagedRestoreJob(startPatch, 'start');
            }
          } catch { /* start outcome remains uncertain */ }
          if (!startAccepted && env.CACHE) {
            try { await env.CACHE.put(`restore_handoff_uncertain:${jobId}`, '1', { expirationTtl: 3600 * 6 }); } catch { /* */ }
          }
          if (!startAccepted) return;
        }
  
        try {
          await withBufferedJournal(env, () => writeAudit(env.DB, {
            username, role: 'owner', action: 'backup.restore', entity: 'backups',
            entity_id: (key || 'upload').split('/').pop() || 'upload',
            detail: `Restauration démarrée (${tableOrder.length} tables, périmètre ${scope}, préservées: ${preservedTables.join(', ') || 'aucune'}, indisponibles: ${unavailableTables.join(', ') || 'aucune'})`,
            ip,
          }));
        } catch { console.error('audit_enqueue_failed_after_restore'); }
      } catch (e: any) {
        const msg = String(e?.message || 'Erreur restauration').slice(0, 180);
        try {
          await setManagedRestoreJob({
            id: jobId, status: 'failed', message: msg === 'RESTORE_START_UNCERTAIN' ? 'Démarrage incertain : la restauration peut avoir commencé. Vérifiez le job et les données avant de réessayer.' : msg === 'RESTORE_TOO_LARGE' ? 'Sauvegarde ou données actuelles au-delà de la limite de restauration (50 000 lignes / 32 Mio) : aucune donnée n’a été remplacée.' : msg, error: msg, progress: 100,
            source_key: key || 'upload', safety_key: safetyKey, started_at: started, finished_at: new Date().toISOString(),
          });
        } catch { console.error('restore_coordinator_update_failed'); }
      }
    };
  
    // Bootstrap and persist encrypted work in R2. The minute Worker trigger
    // claims the started job from Rivet and performs the D1 replacement.
    try {
      const ctx = (c as any).executionCtx;
      if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(runRestore());
      } else {
        await runRestore();
      }
    } catch {
      await runRestore();
    }
  
    return c.json({
      success: true,
      message: 'Restauration démarrée',
      data: { job_id: jobId, status: 'running' },
    });
  });
  
  
  app.post('/api/admin/backups/purge-expired', async (c) => {
    const gate = await verifyBackupAccess(c);
    if (!gate.ok) return gate.response;
    const r = await purgeExpiredBackups(c.env);
    const dbPurge = await purgeExpiredDbBackupsState(c.env.DB);
    return c.json({
      success: true,
      data: { ...r, db_purged_rows: dbPurge.purgedRows },
      message: `${r.deleted} sauvegarde(s) >7 j purgée(s).`,
    });
  });

  const cronAuth = (c: any): Response | null => {
    const auth = String(c.req.header('Authorization') || '').trim();
    const secret = String((c.env as any).CRON_SECRET || '').trim();
    if (!secret) {
      return c.json({
        success: false,
        error: 'CRON_SECRET non configuré. Exécutez: npx wrangler secret put CRON_SECRET',
        code: 'CRON_SECRET_MISSING',
      }, 503);
    }
    const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
    const headerToken = String(c.req.header('X-Cron-Secret') || '').trim();
    if (bearer !== secret && headerToken !== secret) {
      return c.json({ success: false, error: 'Unauthorized', code: 'CRON_UNAUTHORIZED' }, 401);
    }
    return null;
  };
  const purgeAgentSafe = async (env: any) => {
    try {
      return await purgeAgentConversationsOlderThan(env, 30);
    } catch {
      console.error('cron_agent_purge_err');
      return { deleted: 0 };
    }
  };

  /**
   * External cron-job.org entry point (and manual fallback).
   *
   * A 202 response means the Rivet coordinator accepted the job, not that the
   * backup completed. A Worker minute trigger consumes it; poll
   * /api/cron/backup-status?job_id=<job_id> for a matching terminal status.
   * `?wait=1` remains a synchronous path for controlled tests/operations.
   */
  app.post('/api/cron/backup-execute', async (c) => {
    const denied = cronAuth(c);
    if (denied) return denied;
    const started = new Date().toISOString();
    const force = c.req.query('force') === '1';
    const wait = c.req.query('wait') === '1';
    let failureNotified = false;
    const notifyFailure = async () => {
      if (failureNotified) return;
      failureNotified = true;
      await notifyScheduledBackupFailure(c.env);
    };
    try {
      let ctx: ExecutionContext | undefined;
      try { ctx = (c as any).executionCtx; } catch { ctx = undefined; }
      const coordinator = wait ? null : coordinatorFor(c.env);

      if (!wait) {
        if (!coordinator) {
          await notifyFailure();
          return c.json({ success: false, code: 'BACKUP_QUEUE_UNAVAILABLE', error: 'Le coordinateur Rivet de sauvegarde est indisponible.' }, 503);
        }
        let queued: Awaited<ReturnType<typeof enqueueCronBackup>>;
        try { queued = await enqueueCronBackup(c.env, coordinator, force); }
        catch {
          await notifyFailure();
          return c.json({ success: false, code: 'BACKUP_QUEUE_UNAVAILABLE', error: 'Impossible de confirmer la mise en file de la sauvegarde planifiée.' }, 503);
        }
        enqueue(ctx, () => purgeAgentSafe(c.env));
        return c.json({
          success: true,
          accepted: true,
          queued: true,
          skipped: queued.skipped,
          already_running: queued.alreadyRunning,
          message: queued.skipped
            ? 'Sauvegarde déjà faite il y a moins de 12 h — purge 7 j lancée en arrière-plan'
            : queued.alreadyRunning
              ? 'Une sauvegarde est déjà en cours'
              : 'Demande acceptée — vérifier le résultat avec GET /api/cron/backup-status?job_id=<job_id>',
          job_id: queued.job.id,
          status: queued.job.status,
          started,
          timestamp: new Date().toISOString(),
        }, 202);
      }

      // `wait=1` is an explicit synchronous path for controlled callers; normal
      // requests fail closed when Rivet is unavailable and are never run inline.
      const lastRunAt = force ? 0 : await lastBackupRunAt(c.env);
      const unchanged = !force && lastRunAt > 0 && Date.now() - lastRunAt < BACKUP_CRON_COOLDOWN_SEC * 1000;
      const result = await executeCronBackup(c.env, { force, skipBackup: unchanged });
      const safeResult = {
        skipped: typeof result.skipped === 'boolean' ? result.skipped : null,
        snapshot_written: typeof result.snapshot_written === 'boolean' ? result.snapshot_written : null,
        skip_reason: result.skip_reason === 'cooldown' || result.skip_reason === 'unchanged' ? result.skip_reason : null,
        bytes: typeof result.bytes === 'number' ? result.bytes : null,
        changed_tables: typeof result.changed_tables === 'number' ? result.changed_tables : null,
        failure_code: safeBackupFailureCode(result.failure_code),
        failure_stage: safeBackupFailureStage(result.failure_stage),
        failure_reason: safeBackupFailureReason(result.failure_reason),
        failure_detail: safeBackupFailureDetail(result.failure_detail),
      };
      await recordBackupRunHistory(c.env.DB, {
        source: 'scheduled', startedAt: started, finishedAt: new Date().toISOString(),
        success: result.success === true, cooldown: unchanged, result: safeResult,
      });
      const agentPurge = await purgeAgentSafe(c.env);
      if (!result.success) {
        await notifyFailure();
        const failureCode = safeBackupFailureCode(result.failure_code) || 'BACKUP_SCHEDULED_JOB_FAILED';
        const failureStage = safeBackupFailureStage(result.failure_stage) || 'worker_execution';
        return c.json({
          success: false,
          error: backupFailureMessage(failureCode),
          code: failureCode,
          failure_stage: failureStage,
          failure_reason: safeBackupFailureReason(result.failure_reason),
          failure_detail: safeBackupFailureDetail(result.failure_detail),
          timestamp: started,
        }, 500);
      }
      return c.json({ ...result, started, agent_chats_purged: agentPurge.deleted });
    } catch {
      await notifyFailure();
      console.error('cron_backup_exception');
      return c.json({
        success: false,
        error: 'Impossible de lancer ou de terminer la sauvegarde planifiée.',
        code: 'CRON_EXECUTE_FAILED',
        timestamp: started,
      }, 500);
    }
  });

  /** Sanitized scheduled backup history; no backup contents or error details. */
  app.get('/api/cron/backup-history', async (c) => {
    const denied = cronAuth(c);
    if (denied) return denied;
    try {
      return c.json({ success: true, ...(await readBackupRunHistory(c.env.DB)) });
    } catch {
      return c.json({ success: false, code: 'BACKUP_HISTORY_UNAVAILABLE' }, 503);
    }
  });

  /** Status of the last background cron backup (same CRON_SECRET auth). */
  app.get('/api/cron/backup-status', async (c) => {
    const denied = cronAuth(c);
    if (denied) return denied;
    c.header('Cache-Control', 'private, no-store');
    const coordinator = coordinatorFor(c.env);
    if (!coordinator) return c.json({ success: false, code: 'BACKUP_STATUS_UNAVAILABLE' }, 503);
    try {
      const requestedJobId = c.req.query('job_id');
      const status = await boundedCoordinatorCall(coordinator.status(requestedJobId ? { backup_id: requestedJobId } : undefined));
      const job = status.backup;
      if (!job || !['queued', 'running', 'ok', 'failed'].includes(job.status)) return c.json({ success: false, code: 'BACKUP_STATUS_UNAVAILABLE' }, 503);
      if (requestedJobId && (requestedJobId.length > 128 || requestedJobId !== job.id)) return c.json({ success: false, code: 'BACKUP_STATUS_UNAVAILABLE' }, 503);
      const jobResult = job.result || {};
      const failureCode = job.status === 'failed'
        ? safeBackupFailureCode(job.failure_code) || safeBackupFailureCode(job.error) || 'BACKUP_SCHEDULED_JOB_FAILED'
        : null;
      const failureReason = job.status === 'failed' ? safeBackupFailureReason(jobResult.failure_reason) : null;
      const failureDetail = job.status === 'failed' ? safeBackupFailureDetail(jobResult.failure_detail) : null;
      const skipReason: BackupSkipReason = job.skip_reason === 'cooldown' || job.skip_reason === 'unchanged'
        ? job.skip_reason
        : jobResult.skip_reason === 'cooldown' || jobResult.skip_reason === 'unchanged'
          ? jobResult.skip_reason : job.skip_backup ? 'cooldown' : null;
      const snapshotWritten = typeof jobResult.snapshot_written === 'boolean'
        ? jobResult.snapshot_written
        : job.status === 'ok' && jobResult.success === true && jobResult.skipped !== true && typeof jobResult.backup_id === 'string'
          ? true : null;
      const skipped = typeof jobResult.skipped === 'boolean' ? jobResult.skipped
        : typeof job.skip_backup === 'boolean' ? job.skip_backup : null;
      const safeCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
      return c.json({ success: true, data: {
        id: job.id, status: job.status, force: Boolean(job.force), skip_backup: Boolean(job.skip_backup),
        queued_at: job.queued_at || null, started_at: job.started_at || null, finished_at: job.finished_at || null,
        attempts: Number.isSafeInteger(job.attempts) && Number(job.attempts) >= 0 ? Number(job.attempts) : 0,
        failure_code: failureCode,
        failure_stage: job.status === 'failed' ? safeBackupFailureStage(job.failure_stage) || safeBackupFailureStage(jobResult.failure_stage) : null,
        failure_reason: failureReason,
        failure_detail: failureDetail,
        skip_reason: skipReason,
        error: failureCode || undefined,
        result: {
          success: jobResult.success === true,
          skipped,
          snapshot_written: snapshotWritten,
          skip_reason: skipReason,
          bytes: safeCount(jobResult.bytes),
          changed_tables: safeCount(jobResult.changed_tables),
          failure_code: failureCode,
          failure_stage: job.status === 'failed' ? safeBackupFailureStage(job.failure_stage) || safeBackupFailureStage(jobResult.failure_stage) : null,
          failure_reason: failureReason,
          failure_detail: failureDetail,
        },
      } });
    } catch {
      return c.json({ success: false, code: 'BACKUP_STATUS_UNAVAILABLE' }, 503);
    }
  });
  
  
}
