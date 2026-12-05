/** Supabase Agent adapter. Production requires explicit configuration and provisioning. */
import type { Env } from '../env';
import { supabaseJournalConfig } from './journalSupabase';
import { agentKeyFormat, decryptAgentPayload, encryptAgentPayload } from '../../experiments/agent-storage/crypto';

export type AgentStorageFailure = 'configuration' | 'access_denied' | 'endpoint_unavailable' | 'upstream' | 'network' | 'invalid_response' | 'key_missing' | 'key_invalid' | 'decrypt_failed';
export class AgentStorageUnavailable extends Error {
  constructor(readonly reason: AgentStorageFailure = 'invalid_response') { super('Agent history unavailable'); }
}
export class AgentStorageConflict extends Error {
  constructor() { super('Agent history conflict'); }
}

type AgentRpc = 'atlas_agent_get' | 'atlas_agent_put' | 'atlas_agent_list' | 'atlas_agent_tombstone' | 'atlas_agent_transcript_get' | 'atlas_agent_transcript_put' | 'atlas_agent_expire' | 'atlas_agent_cleanup_claim' | 'atlas_agent_cleanup_finish' | 'atlas_agent_upload_begin' | 'atlas_agent_upload_finish' | 'atlas_agent_put_with_receipt' | 'atlas_agent_get_write_receipt';
type DraftEnv = Env;

/** Hash exact authenticated username; never use a lossy R2-safe encoding. */
export async function agentAccountId(username: string): Promise<string> {
  if (!username || username.length > 200) throw new AgentStorageUnavailable();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`atlas-agent-account-v1|${username}`));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

async function rpc(env: DraftEnv, name: AgentRpc, body: object, fetcher: typeof fetch): Promise<any> {
  let config: ReturnType<typeof supabaseJournalConfig>;
  try { config = supabaseJournalConfig(env); }
  catch { throw new AgentStorageUnavailable('configuration'); }
  const headers: Record<string, string> = { apikey: config.key, 'content-type': 'application/json' };
  if (!config.key.startsWith('sb_secret_')) headers.Authorization = `Bearer ${config.key}`;
  let response: Response;
  try {
    response = await fetcher(`${config.base}/rest/v1/rpc/${name}`, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(8000) });
  } catch { throw new AgentStorageUnavailable('network'); }
  if (!response.ok) {
    const reason = response.status === 401 || response.status === 403 ? 'access_denied' : response.status === 404 ? 'endpoint_unavailable' : 'upstream';
    throw new AgentStorageUnavailable(reason);
  }
  try { return await response.json(); }
  catch { throw new AgentStorageUnavailable('invalid_response'); }
}
function validVersion(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 128; }
function validThread(id: string): boolean { return /^[a-zA-Z0-9._-]{1,80}$/.test(id) && id !== '.' && id !== '..'; }
const loggedKeyFailures = new Set<string>();
function secret(env: DraftEnv): string {
  const value = String(env.AGENT_HISTORY_ENCRYPTION_KEY || '');
  const status = agentKeyFormat(value);
  if (status !== 'valid') {
    if (!loggedKeyFailures.has(status)) {
      loggedKeyFailures.add(status);
      console.error(`[agent-storage] encryption key ${status}`);
    }
    throw new AgentStorageUnavailable(status === 'missing' ? 'key_missing' : 'key_invalid');
  }
  return value;
}

/** One bounded request, decrypting small title summaries without fetching messages. */
export async function listAgentDraft(env: DraftEnv, username: string, fetcher: typeof fetch = fetch): Promise<Array<{ id: string; title: string; message_count: number; updated_at: string }>> {
  const account = await agentAccountId(username); const key = secret(env);
  const rows = await rpc(env, 'atlas_agent_list', { p_account: account, p_limit: 20 }, fetcher);
  if (!Array.isArray(rows) || rows.length > 20 || rows.some(row => !row || typeof row.id !== 'string' || !validThread(row.id) || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at)) || typeof row.encrypted_summary !== 'string' || row.encrypted_summary.length > 4096)) throw new AgentStorageUnavailable();
  try {
    return await Promise.all(rows.map(async row => {
      const raw = await decryptAgentPayload(key, `${account}:summary`, row.id, row.encrypted_summary);
      const summary = JSON.parse(raw);
      if (typeof summary.title !== 'string' || summary.title.length > 200 || !Number.isSafeInteger(summary.message_count) || summary.message_count < 0 || summary.message_count > 500) throw new Error('invalid summary');
      return { id: row.id as string, title: summary.title, message_count: summary.message_count as number, updated_at: row.updated_at as string };
    }));
  } catch { throw new AgentStorageUnavailable('decrypt_failed'); }
}

/** No fallback to legacy R2. Returns only after authenticated decryption. */
export async function getAgentDraft(env: DraftEnv, username: string, thread: string, fetcher: typeof fetch = fetch): Promise<{ payload: string; version: string } | null> {
  if (!validThread(thread)) throw new AgentStorageUnavailable();
  const key = secret(env); const account = await agentAccountId(username);
  const row = await rpc(env, 'atlas_agent_get', { p_account: account, p_thread: thread }, fetcher);
  if (row === null) return null;
  if (!row || typeof row.payload !== 'string' || !validVersion(row.version)) throw new AgentStorageUnavailable();
  try { return { payload: await decryptAgentPayload(key, account, thread, row.payload), version: row.version }; }
  catch { throw new AgentStorageUnavailable(); }
}

/** Explicit create-only null or previously observed version; never blind write. */
export async function putAgentDraft(env: DraftEnv, username: string, thread: string, payload: string, version: string | null, summary: { title: string; message_count: number }, fetcher: typeof fetch = fetch): Promise<string> {
  if (!validThread(thread) || (version !== null && !validVersion(version))) throw new AgentStorageUnavailable();
  const key = secret(env); const account = await agentAccountId(username);
  if (!summary || typeof summary.title !== 'string' || summary.title.length > 200 || !Number.isSafeInteger(summary.message_count) || summary.message_count < 0 || summary.message_count > 500) throw new AgentStorageUnavailable();
  let ciphertext: string; let encryptedSummary: string;
  try {
    ciphertext = await encryptAgentPayload(key, account, thread, payload);
    encryptedSummary = await encryptAgentPayload(key, `${account}:summary`, thread, JSON.stringify(summary));
  }
  catch { throw new AgentStorageUnavailable(); }
  const result = await rpc(env, 'atlas_agent_put', { p_account: account, p_thread: thread, p_payload: ciphertext, p_expected_version: version, p_summary: encryptedSummary }, fetcher);
  if (result?.ok === false && result.conflict === true) throw new AgentStorageConflict();
  if (result?.ok !== true || !validVersion(result.version)) throw new AgentStorageUnavailable();
  return result.version;
}

/** Preview-only metadata tombstone. It does not remove attachments. */
export async function tombstoneAgentDraft(env: DraftEnv, username: string, thread: string, fetcher: typeof fetch = fetch): Promise<void> {
  if (!validThread(thread)) throw new AgentStorageUnavailable();
  const account = await agentAccountId(username);
  const result = await rpc(env, 'atlas_agent_tombstone', { p_account: account, p_thread: thread }, fetcher);
  if (result?.ok !== true) throw new AgentStorageUnavailable();
}

/** Explicitly limited to an isolated test environment, never production/demo. */
export function useAgentStoragePreview(env: any): boolean {
  return env?.ENVIRONMENT === 'agent-storage-test' && env?.AGENT_STORAGE_PREVIEW === '1' && env?.ATLAS_DEMO !== '1';
}

/** Explicit production opt-in; demo remains isolated. No R2 fallback on failure. */
export function useAgentSupabaseStorage(env: any): boolean {
  return useAgentStoragePreview(env) || (env?.ENVIRONMENT === 'production' && env?.AGENT_HISTORY_STORAGE === 'supabase' && env?.ATLAS_DEMO !== '1');
}
/** Staged encrypted R2 image support; production requires an explicit beta
 * selector and cleanup, and is never enabled by storage selection alone. */
export function useAgentImageStorage(env: any): boolean {
  return useAgentStoragePreview(env) || (useAgentSupabaseStorage(env) && env?.AGENT_IMAGE_STORAGE === 'r2-beta' && env?.AGENT_CLEANUP_ENABLED === '1');
}
export function useAgentScheduledCleanup(env: any): boolean {
  return useAgentSupabaseStorage(env) && env?.AGENT_CLEANUP_ENABLED === '1';
}
export function agentSupabaseStorageLabel(env: any): 'supabase' | 'supabase-preview' {
  return useAgentStoragePreview(env) ? 'supabase-preview' : 'supabase';
}

/** Independent encrypted model-context revision, never falls back to R2. */
export async function getAgentTranscriptDraft(env: DraftEnv, username: string, thread: string, fetcher: typeof fetch = fetch): Promise<{ payload: string; version: string } | null> {
  if (!validThread(thread)) throw new AgentStorageUnavailable();
  const key = secret(env); const account = await agentAccountId(username);
  const row = await rpc(env, 'atlas_agent_transcript_get', { p_account: account, p_thread: thread }, fetcher);
  if (row === null) return null;
  if (!row || typeof row.payload !== 'string' || !validVersion(row.version)) throw new AgentStorageUnavailable();
  try { return { payload: await decryptAgentPayload(key, `${account}:transcript`, thread, row.payload), version: row.version }; }
  catch { throw new AgentStorageUnavailable(); }
}

export async function putAgentTranscriptDraft(env: DraftEnv, username: string, thread: string, payload: string, version: string | null, fetcher: typeof fetch = fetch): Promise<string> {
  if (!validThread(thread) || (version !== null && !validVersion(version))) throw new AgentStorageUnavailable();
  const key = secret(env); const account = await agentAccountId(username);
  let ciphertext: string;
  try { ciphertext = await encryptAgentPayload(key, `${account}:transcript`, thread, payload); }
  catch { throw new AgentStorageUnavailable(); }
  const result = await rpc(env, 'atlas_agent_transcript_put', { p_account: account, p_thread: thread, p_payload: ciphertext, p_expected_version: version }, fetcher);
  if (result?.ok === false && result.conflict === true) throw new AgentStorageConflict();
  if (result?.ok !== true || !validVersion(result.version)) throw new AgentStorageUnavailable();
  return result.version;
}

/**
 * Prepare the parent required by a first model turn. Create-only CAS prevents
 * overwriting an existing snapshot or reviving a deleted/expired thread. A
 * concurrent successful creator is accepted only after a fresh readable get.
 * This helper is not connected to live or preview chat routes yet.
 */
export async function ensureAgentParentDraft(env: DraftEnv, username: string, thread: string, fetcher: typeof fetch = fetch): Promise<void> {
  if (await getAgentDraft(env, username, thread, fetcher)) return;
  const snapshot = { title: 'Sans titre', messages: [], updated_at: new Date().toISOString() };
  try {
    await putAgentDraft(env, username, thread, JSON.stringify(snapshot), null, { title: snapshot.title, message_count: 0 }, fetcher);
  } catch (error) {
    if (!(error instanceof AgentStorageConflict)) throw error;
    if (!(await getAgentDraft(env, username, thread, fetcher))) throw error;
  }
}

/** Worker-only queue bridge for isolated testing; not installed as a cron. */
export function agentCleanupQueueDraft(env: DraftEnv, fetcher: typeof fetch = fetch) {
  const validToken = (token: string) => /^[a-f0-9]{32,64}$/.test(token);
  return {
    async expire(limit: number): Promise<number> {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new AgentStorageUnavailable();
      const result = await rpc(env, 'atlas_agent_expire', { p_limit: limit }, fetcher);
      if (!Number.isInteger(result) || result < 0 || result > limit) throw new AgentStorageUnavailable();
      return result;
    },
    async claim(token: string, limit: number): Promise<Array<{ account_id: string; thread_id: string; attempts: number }>> {
      if (!validToken(token) || !Number.isInteger(limit) || limit < 1 || limit > 25) throw new AgentStorageUnavailable();
      const result = await rpc(env, 'atlas_agent_cleanup_claim', { p_token: token, p_limit: limit }, fetcher);
      if (!Array.isArray(result) || result.length > limit || result.some(job => !job || typeof job.account_id !== 'string' || !/^[a-f0-9]{64}$/.test(job.account_id) || typeof job.thread_id !== 'string' || !validThread(job.thread_id) || !Number.isSafeInteger(job.attempts) || job.attempts < 1)) throw new AgentStorageUnavailable();
      return result.map(job => ({ account_id: job.account_id, thread_id: job.thread_id, attempts: job.attempts }));
    },
    async finish(job: { account_id: string; thread_id: string }, token: string, complete: boolean): Promise<boolean> {
      if (!/^[a-f0-9]{64}$/.test(job.account_id) || !validThread(job.thread_id) || !validToken(token) || typeof complete !== 'boolean') throw new AgentStorageUnavailable();
      const result = await rpc(env, 'atlas_agent_cleanup_finish', { p_account: job.account_id, p_thread: job.thread_id, p_token: token, p_complete: complete }, fetcher);
      if (typeof result !== 'boolean') throw new AgentStorageUnavailable();
      return result;
    },
  };
}

/** SQL-backed upload fence for isolated testing; accounts are server-derived. */
export function agentUploadFenceDraft(env: DraftEnv, fetcher: typeof fetch = fetch) {
  async function invoke(name: 'atlas_agent_upload_begin' | 'atlas_agent_upload_finish', account: string, thread: string, imageId: string, removed?: boolean): Promise<boolean> {
    if (!/^[a-f0-9]{64}$/.test(account) || !validThread(thread) || !/^[a-f0-9]{32}$/.test(imageId)) throw new AgentStorageUnavailable();
    const result = await rpc(env, name, { p_account: account, p_thread: thread, p_image: imageId, ...(removed === undefined ? {} : { p_removed: removed }) }, fetcher);
    if (typeof result !== 'boolean') throw new AgentStorageUnavailable();
    return result;
  }
  return {
    begin: (account: string, thread: string, imageId: string) => invoke('atlas_agent_upload_begin', account, thread, imageId),
    finish: (account: string, thread: string, imageId: string, removed: boolean) => invoke('atlas_agent_upload_finish', account, thread, imageId, removed),
  };
}


/** Receipt protocol is strictly isolated until migrations and retention are verified. */
export function useAgentReceiptsPreview(env: any): boolean {
  return useAgentStoragePreview(env) && env?.AGENT_OPERATION_RECEIPTS_PREVIEW === '1';
}

function canonicalJson(value: unknown, depth = 0): string {
  if (depth > 64) throw new AgentStorageUnavailable();
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(v => canonicalJson(v, depth + 1)).join(',')}]`;
  if (typeof value === 'object') return `{${Object.keys(value as object).sort().map(k => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k], depth + 1)}`).join(',')}}`;
  throw new AgentStorageUnavailable();
}

/** Domain-separated HMAC avoids exposing an offline-testable digest of chat text. */
async function receiptFingerprint(key: string, account: string, thread: string, version: string | null, title: string, messages: unknown[]): Promise<string> {
  try {
    const bytes = Uint8Array.from(atob(key), ch => ch.charCodeAt(0));
    if (bytes.length !== 32 || btoa(String.fromCharCode(...bytes)) !== key) throw new Error('invalid key');
    const base = await crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey']);
    const hmac = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode('atlas-agent-receipts-v1'), info: new TextEncoder().encode('snapshot fingerprint') }, base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
    const input = canonicalJson(['atlas-agent-write-v1', account, thread, version, title, messages]);
    const digest = await crypto.subtle.sign('HMAC', hmac, new TextEncoder().encode(input));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch { throw new AgentStorageUnavailable(); }
}
export type AgentWriteReceipt = { operation_id: string; version: string; current_version: string; replayed?: boolean };
function validReceipt(row: any, operationId: string): row is AgentWriteReceipt {
  return row && row.operation_id === operationId && validVersion(row.version) && validVersion(row.current_version);
}

/** Atomic snapshot + receipt; only available behind the isolated preview flag. */
export async function putAgentDraftWithReceipt(env: DraftEnv, username: string, thread: string, payload: string, version: string | null, summary: { title: string; message_count: number }, operationId: string, messages: unknown[], fetcher: typeof fetch = fetch): Promise<AgentWriteReceipt> {
  if (!useAgentReceiptsPreview(env) || !validThread(thread) || !/^[a-f0-9]{32}$/.test(operationId) || (version !== null && !validVersion(version)) || !Array.isArray(messages) || messages.length > 500 || typeof summary?.title !== 'string' || summary.title.length > 200 || !Number.isSafeInteger(summary.message_count) || summary.message_count !== messages.length) throw new AgentStorageUnavailable();
  const key = secret(env), account = await agentAccountId(username);
  const requestHash = await receiptFingerprint(key, account, thread, version, summary.title, messages);
  let ciphertext: string, encryptedSummary: string;
  try { ciphertext = await encryptAgentPayload(key, account, thread, payload); encryptedSummary = await encryptAgentPayload(key, `${account}:summary`, thread, JSON.stringify(summary)); }
  catch { throw new AgentStorageUnavailable(); }
  const row = await rpc(env, 'atlas_agent_put_with_receipt', { p_account: account, p_thread: thread, p_operation_id: operationId, p_request_hash: requestHash, p_payload: ciphertext, p_expected_version: version, p_summary: encryptedSummary }, fetcher);
  if (row?.ok === false && row.conflict === true) throw new AgentStorageConflict();
  if (row?.ok !== true || !validReceipt(row, operationId) || typeof row.replayed !== 'boolean') throw new AgentStorageUnavailable();
  return { operation_id: row.operation_id, version: row.version, current_version: row.current_version, replayed: row.replayed };
}

export async function getAgentWriteReceipt(env: DraftEnv, username: string, thread: string, operationId: string, fetcher: typeof fetch = fetch): Promise<AgentWriteReceipt | null> {
  if (!useAgentReceiptsPreview(env) || !validThread(thread) || !/^[a-f0-9]{32}$/.test(operationId)) throw new AgentStorageUnavailable();
  const row = await rpc(env, 'atlas_agent_get_write_receipt', { p_account: await agentAccountId(username), p_thread: thread, p_operation_id: operationId }, fetcher);
  if (row === null) return null;
  if (!validReceipt(row, operationId)) throw new AgentStorageUnavailable();
  return { operation_id: row.operation_id, version: row.version, current_version: row.current_version };
}
