/** Buffered journal producer. Every accepted event is encrypted in the Worker
 * before being handed to the selected Rivet outbox. No local or Cloudflare DO
 * queue is permitted as a fallback. */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Env } from '../env';
import { inDemoScope } from './dataScope';
import { normalizeApiPath, type ApiLogRow } from './apiLog';
import { resolveRootDb } from './schema';
import { supabaseJournalConfig } from './journalSupabase';
import { enqueueRivetJournal, isRivetJournalSelected, type RivetJournalItem } from './journalRivet';

type AuditRequestContext = { journal_trace_id?: string; ip?: string | null; ua?: string | null; surface?: string | null; device_context?: Record<string, unknown>; country?: string | null; city?: string | null; region?: string | null; asn?: number | null; as_org?: string | null };
export type RivetJournalEnqueuer = (env: Env, item: RivetJournalItem) => Promise<void>;
type JournalScope = { env: Env; root: object | null; request?: AuditRequestContext; enqueue: RivetJournalEnqueuer };
const scope = new AsyncLocalStorage<JournalScope>();
export function withBufferedJournal<T>(
  env: Env,
  fn: () => T,
  request?: AuditRequestContext,
  enqueue: RivetJournalEnqueuer = enqueueRivetJournal,
): T {
  if ((env.JOURNAL_ARCHIVE_MODE !== 'buffered' && env.JOURNAL_ARCHIVE_MODE !== 'supabase') || env.ATLAS_DEMO === '1' || inDemoScope()) return fn();
  const root = resolveRootDb(env.DB);
  const parent = scope.getStore();
  const inherited = parent && parent.root === root && parent.env === env ? parent.request : undefined;
  return scope.run({ env, root, request: request ?? inherited, enqueue }, fn);
}

export async function enqueueBufferedJournal(
  env: Env,
  kind: 'api' | 'audit',
  data: unknown,
  enqueue: RivetJournalEnqueuer = enqueueRivetJournal,
): Promise<void> {
  if (!isRivetJournalSelected(env)) throw new Error('Rivet journal backend required');
  if (env.JOURNAL_ARCHIVE_MODE === 'supabase') supabaseJournalConfig(env);
  else if (env.JOURNAL_ARCHIVE_MODE !== 'buffered' || !env.JOURNAL_ARCHIVE || env.JOURNAL_ARCHIVE === env.IMAGES) throw new Error('Journal sink configuration missing');
  let secret: Uint8Array;
  try { secret = Uint8Array.from(atob(env.JOURNAL_ENCRYPTION_KEY || ''), c => c.charCodeAt(0)); } catch { throw new Error('Journal encryption key invalid'); }
  if (secret.length !== 32) throw new Error('Journal encryption key invalid');
  const now = new Date(); const iso = now.toISOString();
  const path = `${kind}-journal/v1/${iso.slice(0, 10)}/${iso.replace(/[:.]/g, '-')}-${crypto.randomUUID()}.journal`;
  const key = await crypto.subtle.importKey('raw', new Uint8Array(secret), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const content = new TextEncoder().encode(JSON.stringify({ version: 1, created_at: iso, ...data as object }));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(path) }, key, content));
  const bytes = new Uint8Array(16 + encrypted.length); bytes.set(new TextEncoder().encode('AJR1')); bytes.set(iv, 4); bytes.set(encrypted, 16);
  if (bytes.length > 100_000) throw new Error('Journal event too large');
  let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
  const ciphertext = btoa(binary);
  const destination = env.JOURNAL_ARCHIVE_MODE === 'supabase' ? 'supabase' : 'r2';

  // Retries use the same path and ciphertext inside enqueueRivetJournal. A
  // backend outage is visible to the caller; no alternate queue is attempted.
  await enqueue(env, { path, ciphertext, destination });
}

export async function enqueueBufferedApi(env: Env, row: ApiLogRow, enqueue: RivetJournalEnqueuer = enqueueRivetJournal): Promise<void> {
  await enqueueBufferedJournal(env, 'api', { ...row, path: normalizeApiPath(row.path) }, enqueue);
}

/** Returns false only when this request is not using the buffered mode. */
export async function enqueueBufferedAudit(db: D1Database, row: Record<string, unknown>): Promise<boolean> {
  const current = scope.getStore();
  if (!current || inDemoScope()) return false;
  if (!current.root || resolveRootDb(db) !== current.root) throw new Error('Journal database scope mismatch');
  await enqueueBufferedJournal(current.env, 'audit', { ...current.request, ...row, ip: row.ip || current.request?.ip || null }, current.enqueue);
  return true;
}
