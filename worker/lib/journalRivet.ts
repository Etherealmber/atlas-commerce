import { createClient } from 'rivetkit/client';
import type { Env } from '../env';
import { journalRpc, JournalConfigurationError, JournalServiceError, supabaseJournalConfig } from './journalSupabase';

const RIVET_HOST = 'haytamhgghts02-api.onrivet.dev';
export const PRODUCTION_JOURNAL_ACTOR_KEY = ['journal-v1'] as const;
const MAX_BATCH = 25;
const LEGACY_COPY_BATCH = 10;
const MAX_BATCHES_PER_RUN = 4;
const MAX_EVENT_BYTES = 100_000;
const MAX_SUPABASE_BATCH_BYTES = 500_000;
const ITEM_PATH = /^(?:api|audit)-journal\/v1\/\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f-]{36}\.journal$/;
const FAILURE_REASONS = new Set(['configuration', 'credentials', 'schema', 'event_or_schema', 'rate_limit', 'decrypt', 'service']);

type RivetJournalItem = { path: string; ciphertext: string; destination: 'r2' | 'supabase'; created_at?: string };
type JournalEvent = { p_key: string; p_kind: 'api' | 'audit'; p_data: object };
type RivetJournalActor = {
  enqueueBatch: (payload: { items: RivetJournalItem[] }) => Promise<{ accepted: boolean; accepted_count?: number; code?: string }>;
  nextBatch: (options: { limit: number }) => Promise<{ items: RivetJournalItem[]; code?: string }>;
  acknowledge: (payload: { paths: string[] }) => Promise<{ acknowledged: boolean; removed_count?: number; pending_count?: number }>;
  status: () => Promise<{ pending_count: number; oldest_pending?: string | null; last_failure?: { reason?: string; at?: string | null } | null }>;
  recordFailure: (payload: { reason: string }) => Promise<{ recorded: boolean }>;
};
type RivetClient = { journalBuffer?: { getOrCreate: (key: readonly string[]) => RivetJournalActor } };

export function isRivetJournalSelected(env: Pick<Env, 'JOURNAL_BUFFER_BACKEND'> | undefined): boolean {
  return String(env?.JOURNAL_BUFFER_BACKEND || '').trim().toLowerCase() === 'rivet';
}

function rivetConfig(env: Pick<Env, 'RIVET_ENDPOINT' | 'RIVET_TOKEN'>): { endpoint: string; token: string } | null {
  const token = String(env.RIVET_TOKEN || '').trim();
  const endpoint = String(env.RIVET_ENDPOINT || `https://${RIVET_HOST}`).trim();
  if (!token) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.hostname !== RIVET_HOST || url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    return { endpoint: url.origin, token };
  } catch {
    return null;
  }
}

function journalActor(env: Env, key: readonly string[] = PRODUCTION_JOURNAL_ACTOR_KEY): RivetJournalActor {
  const config = rivetConfig(env);
  if (!config) throw new Error('RIVET_NOT_CONFIGURED');
  const client = createClient(config) as unknown as RivetClient;
  const actor = client.journalBuffer?.getOrCreate(key);
  if (!actor) throw new Error('RIVET_JOURNAL_BUFFER_UNAVAILABLE');
  return actor;
}

async function bounded<T>(promise: Promise<T>, timeoutMs: number, timeoutCode: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(timeoutCode)), timeoutMs); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function enqueueRivetJournal(env: Env, item: RivetJournalItem): Promise<void> {
  const actor = journalActor(env);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const accepted = await bounded(actor.enqueueBatch({ items: [item] }), 2_500, 'RIVET_JOURNAL_TIMEOUT');
      if (accepted.accepted !== true || accepted.accepted_count !== 1) throw new Error('RIVET_JOURNAL_REJECTED');
      return;
    } catch (error) {
      if (error instanceof Error && error.message === 'RIVET_JOURNAL_REJECTED') throw error;
    }
  }
  throw new Error('RIVET_JOURNAL_UNAVAILABLE');
}

export async function getRivetJournalStatus(env: Env, key: readonly string[] = PRODUCTION_JOURNAL_ACTOR_KEY) {
  const actor = journalActor(env, key);
  const status = await bounded(actor.status(), 4_000, 'RIVET_JOURNAL_TIMEOUT');
  if (!Number.isSafeInteger(status.pending_count) || status.pending_count < 0) throw new Error('RIVET_JOURNAL_INVALID_STATUS');
  const reason = String(status.last_failure?.reason || '');
  const lastFailure = FAILURE_REASONS.has(reason)
    ? { reason, at: typeof status.last_failure?.at === 'string' ? status.last_failure.at : null }
    : null;
  return {
    pending_count: status.pending_count,
    oldest_pending: typeof status.oldest_pending === 'string' ? status.oldest_pending : null,
    last_failure: lastFailure,
  };
}

/** Copy one bounded page of legacy Durable Object entries into Rivet without
 * deleting the source. The old Durable Object alarm remains the rollback and
 * delivery path until its own queue drains. Stable paths make the copy idempotent. */
export async function migrateLegacyJournalBatch(env: Env): Promise<{ copied: number; has_more: boolean }> {
  if (!isRivetJournalSelected(env) || !env.JOURNAL_BUFFER) return { copied: 0, has_more: false };
  const stub = env.JOURNAL_BUFFER.get(env.JOURNAL_BUFFER.idFromName('journal-v1'));
  const cursorResponse = await bounded(stub.fetch('https://journal-buffer/migration/cursor'), 4_000, 'JOURNAL_LEGACY_CURSOR_TIMEOUT');
  if (!cursorResponse.ok) throw new Error('JOURNAL_LEGACY_CURSOR_UNAVAILABLE');
  const cursorData = await cursorResponse.json().catch(() => null) as { cursor?: unknown } | null;
  const cursor = typeof cursorData?.cursor === 'string' && ITEM_PATH.test(cursorData.cursor) ? cursorData.cursor : null;
  const url = new URL('https://journal-buffer/migration/export');
  url.searchParams.set('limit', String(LEGACY_COPY_BATCH));
  if (cursor) url.searchParams.set('after', cursor);
  const response = await bounded(stub.fetch(url.toString()), 5_000, 'JOURNAL_LEGACY_EXPORT_TIMEOUT');
  if (!response.ok) throw new Error('JOURNAL_LEGACY_EXPORT_UNAVAILABLE');
  const page = await response.json().catch(() => null) as { items?: RivetJournalItem[]; next_cursor?: string | null; has_more?: boolean } | null;
  if (!page || !Array.isArray(page.items) || typeof page.has_more !== 'boolean') throw new Error('JOURNAL_LEGACY_EXPORT_INVALID');
  if (!page.items.length) {
    if (page.has_more) throw new Error('JOURNAL_LEGACY_EXPORT_INVALID');
    if (cursor) {
      const reset = await bounded(stub.fetch('https://journal-buffer/migration/cursor', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cursor: null }),
      }), 4_000, 'JOURNAL_LEGACY_CURSOR_TIMEOUT');
      if (!reset.ok) throw new Error('JOURNAL_LEGACY_CURSOR_WRITE_FAILED');
    }
    return { copied: 0, has_more: false };
  }
  if (page.items.some(item => !item || typeof item.path !== 'string' || !ITEM_PATH.test(item.path) || typeof item.ciphertext !== 'string')) {
    throw new Error('JOURNAL_LEGACY_EXPORT_INVALID');
  }
  const actor = journalActor(env);
  const accepted = await bounded(actor.enqueueBatch({ items: page.items }), 6_000, 'RIVET_JOURNAL_ENQUEUE_TIMEOUT');
  if (accepted.accepted !== true || accepted.accepted_count !== page.items.length) throw new Error('RIVET_JOURNAL_MIGRATION_REJECTED');
  const nextCursor = page.has_more && typeof page.next_cursor === 'string' && ITEM_PATH.test(page.next_cursor) ? page.next_cursor : null;
  if (page.has_more && !nextCursor) throw new Error('JOURNAL_LEGACY_EXPORT_INVALID');
  const saved = await bounded(stub.fetch('https://journal-buffer/migration/cursor', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cursor: nextCursor }),
  }), 4_000, 'JOURNAL_LEGACY_CURSOR_TIMEOUT');
  if (!saved.ok) throw new Error('JOURNAL_LEGACY_CURSOR_WRITE_FAILED');
  return { copied: page.items.length, has_more: Boolean(nextCursor) };
}

function decodeCiphertext(encoded: string): Uint8Array {
  if (typeof encoded !== 'string' || encoded.length > 140_000) throw new Error('invalid_ciphertext');
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0)); }
  catch { throw new Error('invalid_ciphertext'); }
  if (bytes.length < 32 || bytes.length > MAX_EVENT_BYTES || new TextDecoder().decode(bytes.slice(0, 4)) !== 'AJR1') throw new Error('invalid_ciphertext');
  return bytes;
}

async function decryptEvent(env: Env, item: RivetJournalItem, bytes: Uint8Array): Promise<JournalEvent> {
  let secret: Uint8Array;
  try { secret = Uint8Array.from(atob(env.JOURNAL_ENCRYPTION_KEY || ''), character => character.charCodeAt(0)); }
  catch { throw new JournalConfigurationError(); }
  if (secret.length !== 32) throw new JournalConfigurationError();
  const key = await crypto.subtle.importKey('raw', new Uint8Array(secret), 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(4, 16), additionalData: new TextEncoder().encode(item.path) },
    key,
    bytes.slice(16),
  );
  const value = JSON.parse(new TextDecoder().decode(plain));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_event');
  return { p_key: item.path, p_kind: item.path.startsWith('api-') ? 'api' : 'audit', p_data: value as object };
}

function failureCategory(error: unknown): string {
  if (error instanceof JournalConfigurationError) return 'configuration';
  if (error instanceof JournalServiceError) {
    if (error.status === 401 || error.status === 403) return 'credentials';
    if (error.status === 404) return 'schema';
    if (error.status === 400 || error.status === 422) return 'event_or_schema';
    if (error.status === 429) return 'rate_limit';
  }
  if (error instanceof Error && error.message === 'invalid_ciphertext') return 'decrypt';
  return 'service';
}

async function acknowledge(actor: RivetJournalActor, paths: string[]): Promise<void> {
  if (!paths.length) return;
  const response = await bounded(actor.acknowledge({ paths }), 4_000, 'RIVET_JOURNAL_ACK_TIMEOUT');
  if (response.acknowledged !== true) throw new Error('RIVET_JOURNAL_ACK_FAILED');
}

async function deliverR2(env: Env, item: RivetJournalItem, bytes: Uint8Array): Promise<void> {
  const bucket = env.JOURNAL_ARCHIVE;
  if (!bucket || bucket === env.IMAGES) throw new JournalConfigurationError();
  await bucket.put(item.path, bytes, {
    onlyIf: new Headers({ 'If-None-Match': '*' }),
    httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'no-store' },
  });
  const stored = await bucket.get(item.path);
  if (!stored) throw new Error('journal_readback_missing');
  const actual = new Uint8Array(await stored.arrayBuffer());
  if (actual.length !== bytes.length || actual.some((value, index) => value !== bytes[index])) throw new Error('journal_readback_mismatch');
}

async function sendOne(env: Env, event: JournalEvent): Promise<void> {
  const result = await journalRpc(env, 'atlas_journal_ingest', event);
  if (result?.accepted !== true) throw new Error('journal_ack_missing');
}

/**
 * Durable, externally scheduled Rivet consumer. It only removes an encrypted
 * envelope after the configured sink has confirmed its stable event key.
 */
export async function drainRivetJournal(env: Env): Promise<{ skipped: boolean; processed: number; remaining: number; batches: number; legacy_copied: number }> {
  if (!isRivetJournalSelected(env)) return { skipped: true, processed: 0, remaining: 0, batches: 0, legacy_copied: 0 };
  if (env.JOURNAL_ARCHIVE_MODE !== 'supabase' && env.JOURNAL_ARCHIVE_MODE !== 'buffered') {
    throw new JournalConfigurationError();
  }
  if (env.JOURNAL_ARCHIVE_MODE === 'supabase') supabaseJournalConfig(env);
  else if (!env.JOURNAL_ARCHIVE || env.JOURNAL_ARCHIVE === env.IMAGES) throw new JournalConfigurationError();

  const actor = journalActor(env);
  let processed = 0;
  let batches = 0;
  let legacyCopied = 0;
  let firstFailure = '';
  const markFailure = (reason: string) => { if (!firstFailure) firstFailure = reason; };
  try {
    legacyCopied = (await migrateLegacyJournalBatch(env)).copied;
  } catch {
    // The source Durable Object remains authoritative for its own backlog;
    // a migration-export failure must not prevent Rivet from draining new work.
    console.error('rivet_journal_legacy_migration_failed');
  }

  while (batches < MAX_BATCHES_PER_RUN) {
    const response = await bounded(actor.nextBatch({ limit: MAX_BATCH }), 5_000, 'RIVET_JOURNAL_TIMEOUT');
    if (!Array.isArray(response.items)) throw new Error('RIVET_JOURNAL_INVALID_BATCH');
    if (!response.items.length) break;
    batches++;

    const supabaseItems: { item: RivetJournalItem; event: JournalEvent; size: number }[] = [];
    const r2Acknowledgements: string[] = [];
    for (const item of response.items) {
      if (!item || typeof item.path !== 'string' || !ITEM_PATH.test(item.path)) {
        markFailure('decrypt');
        continue;
      }
      try {
        const bytes = decodeCiphertext(item.ciphertext);
        if (item.destination === 'supabase' || env.JOURNAL_ARCHIVE_MODE === 'supabase') {
          const event = await decryptEvent(env, item, bytes);
          supabaseItems.push({ item, event, size: new TextEncoder().encode(JSON.stringify(event)).byteLength });
        } else if (item.destination === 'r2' || item.destination === undefined) {
          await deliverR2(env, item, bytes);
          r2Acknowledgements.push(item.path);
        } else {
          markFailure('event_or_schema');
        }
      } catch (error) {
        markFailure(failureCategory(error));
      }
    }

    try {
      await acknowledge(actor, r2Acknowledgements);
      processed += r2Acknowledgements.length;
    } catch (error) {
      markFailure(failureCategory(error));
    }

    while (supabaseItems.length) {
      const chunk: typeof supabaseItems = [];
      let bytes = 0;
      while (supabaseItems.length && (!chunk.length || bytes + supabaseItems[0].size <= MAX_SUPABASE_BATCH_BYTES)) {
        const next = supabaseItems.shift()!;
        chunk.push(next);
        bytes += next.size;
      }
      const paths = chunk.map(entry => entry.item.path);
      try {
        const result = await journalRpc(env, 'atlas_journal_ingest_batch', { p_items: chunk.map(entry => entry.event) });
        if (result?.accepted !== true || result.count !== chunk.length) throw new Error('journal_ack_missing');
        await acknowledge(actor, paths);
        processed += paths.length;
      } catch (error) {
        if (error instanceof JournalServiceError && [400, 404, 422].includes(error.status)) {
          const individuallyAccepted: string[] = [];
          for (const entry of chunk) {
            try {
              await sendOne(env, entry.event);
              individuallyAccepted.push(entry.item.path);
            } catch (singleError) {
              markFailure(failureCategory(singleError));
              if (singleError instanceof JournalServiceError && singleError.status === 404) break;
            }
          }
          try {
            await acknowledge(actor, individuallyAccepted);
            processed += individuallyAccepted.length;
          } catch (ackError) {
            markFailure(failureCategory(ackError));
          }
        } else {
          markFailure(failureCategory(error));
        }
      }
    }
  }

  if (firstFailure) {
    try { await bounded(actor.recordFailure({ reason: firstFailure }), 3_000, 'RIVET_JOURNAL_FAILURE_WRITE_TIMEOUT'); }
    catch { console.error('rivet_journal_failure_status_write_failed'); }
  }
  const current = await getRivetJournalStatus(env);
  return { skipped: false, processed, remaining: current.pending_count, batches, legacy_copied: legacyCopied };
}
