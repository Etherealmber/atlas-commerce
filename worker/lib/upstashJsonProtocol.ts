import type { UpstashCommand, UpstashRustProtocol, UpstashRustResultCode } from './upstashRustWasm';

const MAX_KEY_BYTES = 4_096;
const MAX_VALUE_BYTES = 2_000_000;
const MAX_COMMAND_BYTES = 12_100_000;
const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
const MAX_TTL_SECONDS = 86_400;
const BUMP_SCRIPT = "local current = tonumber(redis.call('GET', KEYS[1]) or '1'); local minimum = tonumber(ARGV[1]) or 1; if current < minimum then current = minimum end; current = current + 1; redis.call('SET', KEYS[1], tostring(current)); return current";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function invalidCommand(): never {
  throw new Error('upstash_cache_rust_command_invalid');
}

/** Match Rust's UTF-8 input handling, including replacing unpaired JS surrogates. */
function normalizeUtf8(value: string): string {
  return decoder.decode(encoder.encode(value));
}

function buildCommand(
  command: UpstashCommand,
  key = '',
  value = '',
  ttlSeconds = 0,
  minimum = 0,
): Uint8Array {
  const keyBytes = encoder.encode(key);
  const valueBytes = encoder.encode(value);
  if (keyBytes.byteLength > MAX_KEY_BYTES || valueBytes.byteLength > MAX_VALUE_BYTES) invalidCommand();

  const normalizedKey = normalizeUtf8(key);
  const normalizedValue = normalizeUtf8(value);
  let parts: unknown[];

  switch (command) {
    case 'PING':
      parts = ['PING'];
      break;
    case 'GET':
      parts = ['GET', normalizedKey];
      break;
    case 'SET': {
      if (!Number.isFinite(ttlSeconds) || ttlSeconds < 0) invalidCommand();
      const ttl = Math.min(MAX_TTL_SECONDS, Math.max(1, Math.floor(ttlSeconds)));
      parts = ['SET', normalizedKey, normalizedValue, 'EX', ttl];
      break;
    }
    case 'EVAL': {
      if (!Number.isFinite(minimum) || minimum < 0 || minimum > MAX_SAFE_INTEGER) invalidCommand();
      const min = Math.max(1, Math.floor(minimum));
      parts = ['EVAL', BUMP_SCRIPT, 1, normalizedKey, min];
      break;
    }
    default:
      return invalidCommand();
  }

  const body = JSON.stringify(parts);
  const bytes = encoder.encode(body);
  if (bytes.byteLength > MAX_COMMAND_BYTES) invalidCommand();
  return bytes;
}

function validateResponse(command: UpstashCommand, status: number, rawPayload: unknown): UpstashRustResultCode {
  const httpStatus = Number.isFinite(status) ? Math.max(0, Math.floor(status)) : 0;
  if (httpStatus === 401 || httpStatus === 403) return 1;
  if (httpStatus >= 300 && httpStatus < 400) return 2;
  if (httpStatus < 200 || httpStatus >= 300) return 3;

  const payload = rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
    ? rawPayload as Record<string, unknown>
    : null;
  if (!payload) return 5;
  if (Object.prototype.hasOwnProperty.call(payload, 'error')) return 4;
  if (!Object.prototype.hasOwnProperty.call(payload, 'result')) return 5;

  const result = payload.result;
  const resultKind = result === null ? 0
    : typeof result === 'string' ? 1
      : typeof result === 'number' ? 2 : 3;
  const resultText = resultKind === 1 ? result as string
    : resultKind === 2 && Number.isFinite(result) ? String(result) : '';
  if (encoder.encode(resultText).byteLength > MAX_VALUE_BYTES) return 5;

  switch (command) {
    case 'PING': return resultKind === 1 && result === 'PONG' ? 0 : 5;
    case 'GET': return resultKind === 0 || resultKind === 1 ? 0 : 5;
    case 'SET': return resultKind === 1 && result === 'OK' ? 0 : 5;
    case 'EVAL': return resultKind === 2 && Number.isSafeInteger(result) && Number(result) >= 1 && Number(result) <= MAX_SAFE_INTEGER ? 0 : 5;
    default: return 5;
  }
}

/** TypeScript/JSON implementation used only when the optional WASM core is absent or fails. */
export const upstashJsonProtocol: UpstashRustProtocol = {
  buildCommand,
  validateResponse,
};
