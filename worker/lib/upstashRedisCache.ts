import { upstashProtocol, upstashWasmReady as rustWasmReady } from './upstashRustWasm';

/**
 * Upstash Redis REST transport for the Worker shared read cache.
 *
 * Cloudflare Workers cannot use Redis raw TCP. The compiled Rust/WASM core
 * builds and validates commands when bundled; a TypeScript/JSON implementation
 * keeps the REST path available when that optional artifact is absent or fails.
 * The Worker supplies HTTPS `fetch`, response streaming, and abort handling.
 */
export type UpstashRedisConfig = {
  UPSTASH_REDIS_REST_URL?: string;
  /** Read/write token used by the cache data path. */
  UPSTASH_REDIS_REST_TOKEN?: string;
  /** Optional read-only token, used only by the provider-health PING. */
  UPSTASH_REDIS_REST_READONLY_TOKEN?: string;
};

export type UpstashCredentialSource = 'worker_env' | 'none';
export type UpstashReadTokenMode = 'readonly' | 'fallback_rw' | 'unavailable';
export type UpstashDiagnosticStage = 'configuration' | 'protocol' | 'fetch' | 'upstash_http' | 'response';
export type UpstashDiagnosticReason =
  | 'url_missing'
  | 'url_invalid'
  | 'token_missing'
  | 'token_masked'
  | 'invalid_token_header_chars'
  | 'request_arguments_invalid'
  | 'fetch_rejected'
  | 'dns_lookup_failed'
  | 'tls_handshake_failed'
  | 'connection_refused'
  | 'connection_reset'
  | 'network_unreachable'
  | 'request_timeout'
  | 'upstream_http_error'
  | 'auth_rejected'
  | 'redirect_rejected'
  | 'redis_command_error'
  | 'invalid_response'
  | 'json_parse_failed'
  | 'cache_value_json_invalid'
  | 'response_read_failed'
  | 'response_too_large'
  | 'rust_core_unavailable'
  | 'command_build_failed'
  | 'unknown_failure';

export type UpstashFetchErrorName =
  | 'AbortError'
  | 'TimeoutError'
  | 'TypeError'
  | 'NetworkError'
  | 'Error'
  | 'OtherError'
  | 'UnknownError';

/** Safe-to-return diagnostic fields only. Never add upstream text or credentials. */
export type UpstashDiagnostic = {
  stage: UpstashDiagnosticStage | null;
  httpStatus: number | null;
  credentialSource: UpstashCredentialSource;
  reason: UpstashDiagnosticReason | null;
  /** Standard error name or a fixed fallback; never the provider's stack. */
  errorName?: UpstashFetchErrorName;
  /** Scrubbed fetch exception message; URLs and bearer credentials are removed. */
  fetchMessage?: string;
  /** Safe token-format metadata; never the token or invalid character itself. */
  tokenByteLength?: number;
  invalidCharacterPosition?: number;
};

export type UpstashResolvedCredentials = {
  source: UpstashCredentialSource;
  url: string | null;
  urlReason: 'url_missing' | 'url_invalid' | null;
  readWriteToken: string | null;
  readWriteReason: 'token_missing' | 'token_masked' | 'invalid_token_header_chars' | null;
  readWriteTokenByteLength?: number;
  readWriteInvalidCharacterPosition?: number;
  readOnlyToken: string | null;
  readOnlyReason: 'token_missing' | 'token_masked' | 'invalid_token_header_chars' | null;
  readOnlyTokenByteLength?: number;
  readOnlyInvalidCharacterPosition?: number;
  /** Effective read credential; uses the read/write token only when the read-only binding is blank. */
  readToken: string | null;
  readTokenMode: UpstashReadTokenMode;
  readTokenReason: 'token_missing' | 'token_masked' | 'invalid_token_header_chars' | null;
  readTokenByteLength?: number;
  readTokenInvalidCharacterPosition?: number;
};

export type UpstashFailureCategory =
  | 'invalid_configuration'
  | 'auth_rejected'
  | 'redirect_rejected'
  | 'http_error'
  | 'command_error'
  | 'invalid_response'
  | 'network_error'
  | 'timeout'
  | 'response_too_large'
  | 'rust_core_unavailable'
  | 'unknown';

export type UpstashPingResult = {
  attempted: boolean;
  connected: boolean;
  latencyMs: number | null;
  category: UpstashFailureCategory | null;
  diagnostic: UpstashDiagnostic;
};

const REQUEST_TIMEOUT_MS = 1_500;
const MAX_RESPONSE_BYTES = 2_100_000;
const MAX_VALUE_BYTES = 2_000_000;
const SAFE_FETCH_ERROR_NAMES = new Set<UpstashFetchErrorName>([
  'AbortError', 'TimeoutError', 'TypeError', 'NetworkError', 'Error',
]);

type DiagnosticOverrides = Partial<Pick<UpstashDiagnostic,
  'stage' | 'httpStatus' | 'reason' | 'errorName' | 'fetchMessage' | 'tokenByteLength' | 'invalidCharacterPosition'
>>;
type RequestMetrics = { attempted: boolean; latencyMs: number | null; httpStatus: number | null };

function reasonForCategory(category: UpstashFailureCategory): UpstashDiagnosticReason {
  switch (category) {
    case 'invalid_configuration': return 'request_arguments_invalid';
    case 'auth_rejected': return 'auth_rejected';
    case 'redirect_rejected': return 'redirect_rejected';
    case 'http_error': return 'upstream_http_error';
    case 'command_error': return 'redis_command_error';
    case 'network_error': return 'fetch_rejected';
    case 'timeout': return 'request_timeout';
    case 'response_too_large': return 'response_too_large';
    case 'rust_core_unavailable': return 'rust_core_unavailable';
    case 'invalid_response': return 'invalid_response';
    default: return 'unknown_failure';
  }
}

function defaultStage(category: UpstashFailureCategory): UpstashDiagnosticStage {
  if (category === 'invalid_configuration') return 'configuration';
  if (category === 'rust_core_unavailable' || category === 'invalid_response') return 'protocol';
  if (category === 'network_error' || category === 'timeout') return 'fetch';
  if (category === 'auth_rejected' || category === 'redirect_rejected' || category === 'http_error') return 'upstash_http';
  return 'response';
}

function safeFetchErrorName(error: unknown): UpstashFetchErrorName {
  try {
    if (!error || typeof error !== 'object') return 'UnknownError';
    const name = (error as { name?: unknown }).name;
    if (typeof name !== 'string' || !name.trim()) return 'UnknownError';
    return SAFE_FETCH_ERROR_NAMES.has(name as UpstashFetchErrorName)
      ? name as UpstashFetchErrorName
      : 'OtherError';
  } catch {
    return 'UnknownError';
  }
}

function stripFetchControlCharacters(value: string): string {
  let output = '';
  for (const character of value) {
    const codePoint = character.codePointAt(0) || 0;
    output += codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f) ? ' ' : character;
  }
  return output;
}

function requestBodySecrets(body: string): string[] {
  const secrets = new Set<string>();
  let visited = 0;
  const visit = (value: unknown, depth = 0): void => {
    if (visited++ >= 256 || depth > 5) return;
    if (typeof value === 'string') {
      if (value.length >= 4 && value.length <= 4096) secrets.add(value);
      const trimmed = value.trim();
      if (depth < 5 && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
        try { visit(JSON.parse(trimmed), depth + 1); } catch { /* not nested JSON */ }
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (value && typeof value === 'object') {
      for (const item of Object.values(value)) visit(item, depth + 1);
    }
  };
  try { visit(JSON.parse(body)); } catch { /* request body is already JSON-built */ }
  return [...secrets];
}

/** Keep useful fetch details while removing credentials and cache request data. */
function scrubFetchMessage(error: unknown, url: string, token: string, requestBody = ''): string | undefined {
  let message = '';
  try {
    const candidate = error && typeof error === 'object' ? (error as { message?: unknown }).message : null;
    if (typeof candidate === 'string') message = candidate;
  } catch { /* error accessors can be hostile */ }
  if (!message) return undefined;

  if (token) message = message.split(`Bearer ${token}`).join('Bearer [redacted]');
  const secrets = [url, token, requestBody, ...requestBodySecrets(requestBody)]
    .filter(secret => typeof secret === 'string' && secret.length >= 4)
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) message = message.split(secret).join('[redacted]');
  message = message
    .replace(/\bBearer[\t ]+(?!\[redacted\])[^\s,;"'<>)}\]]+/gi, 'Bearer [redacted]')
    .replace(/\bhttps?:\/\/[^\s"'<>`]+/gi, '[redacted URL]');
  message = stripFetchControlCharacters(message)
    .replace(/\s+/g, ' ')
    .trim();
  return message ? message.slice(0, 240) : undefined;
}

/** Map only known, stable transport indicators; never return an exception message or cause. */
function fetchFailureReason(error: unknown): UpstashDiagnosticReason {
  const seen = new Set<object>();
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object' && !seen.has(current); depth += 1) {
    seen.add(current);
    let code = '';
    let message = '';
    let cause: unknown;
    try {
      const record = current as { code?: unknown; message?: unknown; cause?: unknown };
      code = typeof record.code === 'string' ? record.code.toUpperCase() : '';
      message = typeof record.message === 'string' ? record.message.toUpperCase() : '';
      cause = record.cause;
    } catch {
      break;
    }
    if (['ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME', 'EAI_FAIL'].includes(code) || /\b(?:ENOTFOUND|EAI_AGAIN|DNS_LOOKUP_FAILED)\b|DNS RESOLUTION/.test(message)) return 'dns_lookup_failed';
    if (/^(?:ERR_TLS|ERR_SSL|CERT_|SELF_SIGNED|UNABLE_TO_VERIFY)/.test(code) || /TLS HANDSHAKE|CERTIFICATE VERIFY|SSL HANDSHAKE/.test(message)) return 'tls_handshake_failed';
    if (code === 'ECONNREFUSED' || /\bECONNREFUSED\b|CONNECTION REFUSED/.test(message)) return 'connection_refused';
    if (['ECONNRESET', 'EPIPE', 'ERR_SOCKET_CLOSED', 'UND_ERR_SOCKET'].includes(code) || /\b(?:ECONNRESET|EPIPE)\b|CONNECTION RESET/.test(message)) return 'connection_reset';
    if (['ENETUNREACH', 'EHOSTUNREACH'].includes(code) || /\b(?:ENETUNREACH|EHOSTUNREACH)\b|NETWORK UNREACHABLE/.test(message)) return 'network_unreachable';
    current = cause;
  }
  return 'fetch_rejected';
}

export class UpstashRedisError extends Error {
  readonly diagnostic: UpstashDiagnostic;

  constructor(
    readonly category: UpstashFailureCategory,
    diagnostic: DiagnosticOverrides = {},
  ) {
    super(`upstash_cache_${category}`);
    this.name = 'UpstashRedisError';
    this.diagnostic = {
      stage: diagnostic.stage ?? defaultStage(category),
      httpStatus: diagnostic.httpStatus ?? null,
      credentialSource: 'none',
      reason: diagnostic.reason ?? reasonForCategory(category),
      ...(diagnostic.errorName ? { errorName: diagnostic.errorName } : {}),
      ...(diagnostic.fetchMessage ? { fetchMessage: diagnostic.fetchMessage } : {}),
      ...(Number.isSafeInteger(diagnostic.tokenByteLength) && Number(diagnostic.tokenByteLength) >= 0
        ? { tokenByteLength: Number(diagnostic.tokenByteLength) } : {}),
      ...(Number.isSafeInteger(diagnostic.invalidCharacterPosition) && Number(diagnostic.invalidCharacterPosition) >= 0
        ? { invalidCharacterPosition: Number(diagnostic.invalidCharacterPosition) } : {}),
    };
  }
}

export function upstashFailureCategory(error: unknown): UpstashFailureCategory {
  if (error instanceof UpstashRedisError) return error.category;
  const message = error instanceof Error ? error.message : '';
  const categories: UpstashFailureCategory[] = [
    'invalid_configuration', 'auth_rejected', 'redirect_rejected', 'http_error', 'command_error', 'invalid_response',
    'network_error', 'timeout', 'response_too_large', 'rust_core_unavailable',
  ];
  for (const category of categories) if (message === `upstash_cache_${category}`) return category;
  if (message === 'upstash_cache_rust_command_invalid' || message === 'upstash_cache_rust_core_allocation_failed') return 'invalid_response';
  return 'unknown';
}

function stripSurroundingQuotes(value: string): string {
  const quote = value[0];
  return value.length >= 2 && (quote === '"' || quote === "'") && value.at(-1) === quote
    ? value.slice(1, -1).trim()
    : value;
}

/** Accept common copy/paste forms from dotenv files without exposing their contents. */
function normalizeBinding(value: string | undefined, key: string, stripBearer = false): string {
  let normalized = String(value || '').trim();
  const assignmentPrefix = new RegExp(`^${key}\\s*=\\s*`, 'i');
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const before = normalized;
    normalized = stripSurroundingQuotes(normalized);
    normalized = normalized.replace(assignmentPrefix, '').trim();
    normalized = stripSurroundingQuotes(normalized);
    if (stripBearer) normalized = normalized.replace(/^Bearer\s+/i, '').trim();
    normalized = stripSurroundingQuotes(normalized);
    if (normalized === before) break;
  }
  return normalized.trim();
}

function normalizedUpstashUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl.trim());
    if (
      url.protocol !== 'https:' ||
      !url.hostname.endsWith('.upstash.io') ||
      url.port ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    ) return null;
    return url.origin;
  } catch {
    return null;
  }
}

type TokenResolution = {
  token: string | null;
  reason: 'token_missing' | 'token_masked' | 'invalid_token_header_chars' | null;
  byteLength?: number;
  invalidCharacterPosition?: number;
};

/** Bearer values are deliberately stricter than the general HTTP field-value grammar. */
function visibleAsciiHeaderValue(value: string): { valid: boolean; byteLength: number; invalidCharacterPosition: number | null } {
  const byteLength = new TextEncoder().encode(value).byteLength;
  let byteOffset = 0;
  let invalidCharacterPosition: number | null = null;
  for (const character of value) {
    const codePoint = character.codePointAt(0) || 0;
    if (invalidCharacterPosition === null && (codePoint < 0x21 || codePoint > 0x7e)) invalidCharacterPosition = byteOffset;
    byteOffset += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return { valid: value.length > 0 && invalidCharacterPosition === null, byteLength, invalidCharacterPosition };
}

function resolveToken(value: string | undefined): TokenResolution {
  const token = String(value || '').trim();
  if (!token) return { token: null, reason: 'token_missing' };
  // A masked placeholder must never be sent as if it were the actual secret.
  if (/^(?:\*{3,}|•{3,}|redacted|masked|\[redacted\]|\[masked\])$/i.test(token) || /[•*]{4,}/.test(token)) {
    return { token: null, reason: 'token_masked' };
  }
  const validation = visibleAsciiHeaderValue(token);
  if (!validation.valid) return {
    token: null,
    reason: 'invalid_token_header_chars',
    byteLength: validation.byteLength,
    ...(validation.invalidCharacterPosition !== null ? { invalidCharacterPosition: validation.invalidCharacterPosition } : {}),
  };
  return { token, reason: null };
}

/**
 * Resolve only Worker environment bindings. There is no D1/settings fallback or
 * decryption path for Upstash credentials in this application.
 */
export function resolveUpstashRedisCredentials(env: UpstashRedisConfig | undefined): UpstashResolvedCredentials {
  const rawUrl = normalizeBinding(env?.UPSTASH_REDIS_REST_URL, 'UPSTASH_REDIS_REST_URL');
  const rawReadWrite = normalizeBinding(env?.UPSTASH_REDIS_REST_TOKEN, 'UPSTASH_REDIS_REST_TOKEN', true);
  const rawReadOnly = normalizeBinding(env?.UPSTASH_REDIS_REST_READONLY_TOKEN, 'UPSTASH_REDIS_REST_READONLY_TOKEN', true);
  const readWrite = resolveToken(rawReadWrite);
  const readOnly = resolveToken(rawReadOnly);
  const url = rawUrl ? normalizedUpstashUrl(rawUrl) : null;
  const readToken = readOnly.token || (!rawReadOnly ? readWrite.token : null);
  const readTokenMode: UpstashReadTokenMode = readOnly.token
    ? 'readonly'
    : !rawReadOnly && readWrite.token
      ? 'fallback_rw'
      : 'unavailable';
  const readTokenReason = readToken
    ? null
    : rawReadOnly
      ? readOnly.reason
      : readWrite.reason || 'token_missing';

  return {
    source: rawUrl || rawReadWrite || rawReadOnly ? 'worker_env' : 'none',
    url,
    urlReason: rawUrl ? (url ? null : 'url_invalid') : 'url_missing',
    readWriteToken: readWrite.token,
    readWriteReason: readWrite.reason,
    ...(readWrite.reason === 'invalid_token_header_chars' ? {
      readWriteTokenByteLength: readWrite.byteLength,
      ...(readWrite.invalidCharacterPosition !== undefined ? { readWriteInvalidCharacterPosition: readWrite.invalidCharacterPosition } : {}),
    } : {}),
    readOnlyToken: readOnly.token,
    readOnlyReason: readOnly.reason,
    ...(readOnly.reason === 'invalid_token_header_chars' ? {
      readOnlyTokenByteLength: readOnly.byteLength,
      ...(readOnly.invalidCharacterPosition !== undefined ? { readOnlyInvalidCharacterPosition: readOnly.invalidCharacterPosition } : {}),
    } : {}),
    readToken,
    readTokenMode,
    readTokenReason,
    ...((rawReadOnly ? readOnly : readWrite).reason === 'invalid_token_header_chars' ? {
      readTokenByteLength: (rawReadOnly ? readOnly : readWrite).byteLength,
      ...((rawReadOnly ? readOnly : readWrite).invalidCharacterPosition !== undefined
        ? { readTokenInvalidCharacterPosition: (rawReadOnly ? readOnly : readWrite).invalidCharacterPosition }
        : {}),
    } : {}),
  };
}

/** Accept only the standard HTTPS Upstash REST endpoint and the read/write token. */
export function upstashRedisConfig(env: UpstashRedisConfig | undefined): { url: string; token: string } | null {
  const resolved = resolveUpstashRedisCredentials(env);
  if (!resolved.url || !resolved.readWriteToken) return null;
  return { url: resolved.url, token: resolved.readWriteToken };
}

export function upstashWasmReady(): boolean {
  return rustWasmReady();
}

/** @deprecated Prefer upstashWasmReady; the JSON protocol remains usable without Rust. */
export function upstashRustReady(): boolean {
  return upstashWasmReady();
}

function monotonicNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function elapsedMs(startedAt: number): number {
  return Math.round(Math.max(0, monotonicNow() - startedAt) * 10) / 10;
}

async function cancelReaderWithinTimeout(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal): Promise<void> {
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason || new Error('upstash_cache_timeout'));
      return;
    }
    onAbort = () => reject(signal.reason || new Error('upstash_cache_timeout'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    await Promise.race([reader.cancel().then(() => undefined, () => undefined), aborted]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

async function readResponseBody(response: Response, controller: AbortController): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_RESPONSE_BYTES) {
        await cancelReaderWithinTimeout(reader, controller.signal);
        throw new UpstashRedisError('response_too_large', {
          stage: 'response', httpStatus: response.status, reason: 'response_too_large',
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export class UpstashRedisRestCache {
  private readonly url: string;
  private readonly token: string;
  private readonly urlFailureReason: 'url_missing' | 'url_invalid' | null;
  private readonly tokenResolution: TokenResolution;

  constructor(
    url: string,
    token: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly credentialSource: UpstashCredentialSource = 'worker_env',
  ) {
    const rawUrl = String(url || '').trim();
    const normalizedUrl = rawUrl ? normalizedUpstashUrl(rawUrl) : null;
    this.url = normalizedUrl || rawUrl;
    this.urlFailureReason = rawUrl ? (normalizedUrl ? null : 'url_invalid') : 'url_missing';
    this.tokenResolution = resolveToken(String(token || '').trim());
    this.token = this.tokenResolution.token || String(token || '').trim();
  }

  /** Read-only connectivity check; it does not create or alter cache keys. */
  async ping(): Promise<boolean> {
    return (await this.command('PING')) === 'PONG';
  }

  /** One PING with secret-free diagnostics and fetch-to-response round-trip timing. */
  async probePing(): Promise<UpstashPingResult> {
    const metrics: RequestMetrics = { attempted: false, latencyMs: null, httpStatus: null };
    try {
      const result = await this.command('PING', '', undefined, 0, 0, metrics);
      if (result !== 'PONG') {
        return {
          attempted: metrics.attempted,
          connected: false,
          latencyMs: metrics.latencyMs,
          category: 'invalid_response',
          diagnostic: {
            stage: 'response', httpStatus: metrics.httpStatus,
            credentialSource: this.credentialSource, reason: 'invalid_response',
          },
        };
      }
      return {
        attempted: metrics.attempted,
        connected: true,
        latencyMs: metrics.latencyMs,
        category: null,
        diagnostic: {
          stage: null, httpStatus: metrics.httpStatus,
          credentialSource: this.credentialSource, reason: null,
        },
      };
    } catch (error) {
      const safeError = error instanceof UpstashRedisError ? error : new UpstashRedisError('unknown');
      return {
        attempted: metrics.attempted,
        connected: false,
        latencyMs: metrics.latencyMs,
        category: safeError.category,
        diagnostic: {
          ...safeError.diagnostic,
          httpStatus: safeError.diagnostic.httpStatus ?? metrics.httpStatus,
          credentialSource: this.credentialSource,
        },
      };
    }
  }

  async get(key: string): Promise<string | null> {
    return await this.command('GET', key) as string | null;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    if (new TextEncoder().encode(value).byteLength > MAX_VALUE_BYTES) return false;
    await this.command('SET', key, value, Math.max(1, Math.floor(ttlSeconds)));
    return true;
  }

  /** Atomically advance one shared cache generation through a Rust-built EVAL command. */
  async bumpGeneration(key: string, minimum: number): Promise<number> {
    const result = Number(await this.command('EVAL', key, undefined, undefined, Math.max(1, Math.floor(minimum))));
    if (!Number.isSafeInteger(result) || result < 1) throw new UpstashRedisError('invalid_response');
    return result;
  }

  private async command(
    command: 'PING' | 'GET' | 'SET' | 'EVAL',
    key = '',
    value?: string,
    ttlSeconds = 0,
    minimum = 0,
    metrics?: RequestMetrics,
  ): Promise<unknown> {
    if (this.urlFailureReason) {
      throw new UpstashRedisError('invalid_configuration', {
        stage: 'configuration', reason: this.urlFailureReason,
      });
    }
    if (this.tokenResolution.reason) {
      throw new UpstashRedisError('invalid_configuration', {
        stage: 'configuration',
        reason: this.tokenResolution.reason,
        ...(this.tokenResolution.byteLength !== undefined ? { tokenByteLength: this.tokenResolution.byteLength } : {}),
        ...(this.tokenResolution.invalidCharacterPosition !== undefined
          ? { invalidCharacterPosition: this.tokenResolution.invalidCharacterPosition } : {}),
      });
    }

    const protocol = upstashProtocol();
    let requestBody: string;
    try {
      requestBody = new TextDecoder().decode(protocol.buildCommand(command, key, value, ttlSeconds, minimum));
    } catch (error) {
      if (error instanceof UpstashRedisError) throw error;
      const category = upstashFailureCategory(error);
      throw new UpstashRedisError(category === 'unknown' ? 'invalid_response' : category, {
        stage: 'protocol', reason: 'command_build_failed',
      });
    }

    const validate = (status: number, payload: unknown): number => {
      try {
        return protocol.validateResponse(command, status, payload);
      } catch {
        throw new UpstashRedisError('invalid_response', {
          stage: 'response', httpStatus: status, reason: 'invalid_response',
        });
      }
    };
    let headers: Headers;
    try {
      headers = new Headers();
      headers.set('Authorization', `Bearer ${this.token}`);
      headers.set('Content-Type', 'application/json');
      headers.set('Cache-Control', 'no-store');
    } catch (error) {
      throw new UpstashRedisError('invalid_configuration', {
        stage: 'configuration',
        reason: 'request_arguments_invalid',
        fetchMessage: scrubFetchMessage(error, this.url, this.token, requestBody),
      });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let requestStartedAt: number | null = null;
    const finishRoundTrip = () => {
      if (metrics && requestStartedAt !== null && metrics.latencyMs === null) {
        metrics.latencyMs = elapsedMs(requestStartedAt);
      }
    };
    try {
      let response: Response;
      requestStartedAt = monotonicNow();
      if (metrics) metrics.attempted = true;
      try {
        // URL, bearer header, Headers instance, body type, redirect mode, and
        // AbortSignal are all validated/fixed before passing init to workerd.
        response = await this.fetcher(this.url, {
          method: 'POST',
          // Manual mode refuses redirects, so the bearer token stays on the configured host.
          redirect: 'manual',
          signal: controller.signal,
          headers,
          body: requestBody,
        });
      } catch (error) {
        finishRoundTrip();
        const timedOut = controller.signal.aborted;
        const errorName = safeFetchErrorName(error);
        const reason = timedOut ? 'request_timeout' : fetchFailureReason(error);
        const fetchMessage = scrubFetchMessage(error, this.url, this.token, requestBody);
        // Keep operational logs useful without serializing the URL, bearer token,
        // exception message, cause chain, or stack.
        console.error('[upstash-cache] REST fetch failed', { errorName, classification: reason });
        throw new UpstashRedisError(timedOut ? 'timeout' : 'network_error', {
          stage: 'fetch', reason, errorName, ...(fetchMessage ? { fetchMessage } : {}),
        });
      }
      if (metrics) metrics.httpStatus = response.status;

      if (!response.ok) {
        finishRoundTrip();
        throw rustResponseError(validate(response.status, null), response.status, 'upstash_http');
      }

      try {
        const body = await readResponseBody(response, controller);
        let payload: unknown;
        try {
          payload = JSON.parse(body);
        } catch {
          finishRoundTrip();
          throw new UpstashRedisError('invalid_response', {
            stage: 'response', httpStatus: response.status, reason: 'json_parse_failed',
          });
        }
        const result = validate(response.status, payload);
        finishRoundTrip();
        if (result !== 0) throw rustResponseError(result, response.status, 'response');
        return (payload as { result: unknown }).result;
      } catch (error) {
        finishRoundTrip();
        if (error instanceof UpstashRedisError) throw error;
        if (controller.signal.aborted) {
          throw new UpstashRedisError('timeout', {
            stage: 'response', httpStatus: response.status, reason: 'request_timeout',
          });
        }
        throw new UpstashRedisError('network_error', {
          stage: 'response', httpStatus: response.status, reason: 'response_read_failed',
        });
      }
    } catch (error) {
      finishRoundTrip();
      if (error instanceof UpstashRedisError) throw error;
      if (controller.signal.aborted) {
        throw new UpstashRedisError('timeout', {
          stage: 'fetch', reason: 'request_timeout',
        });
      }
      throw new UpstashRedisError('network_error', {
        stage: 'fetch', reason: 'fetch_rejected',
      });
    } finally {
      clearTimeout(timeout);
    }
  }
}

function rustResponseError(
  code: number,
  httpStatus: number,
  stage: 'upstash_http' | 'response',
): UpstashRedisError {
  let category: UpstashFailureCategory;
  switch (code) {
    case 1: category = 'auth_rejected'; break;
    case 2: category = 'redirect_rejected'; break;
    case 3: category = 'http_error'; break;
    case 4: category = 'command_error'; break;
    case 5: category = 'invalid_response'; break;
    default: category = 'invalid_response'; break;
  }
  return new UpstashRedisError(category, {
    stage,
    httpStatus,
    reason: reasonForCategory(category),
  });
}
