import type { UpstashCommand, UpstashRustProtocol, UpstashRustResultCode } from '../../lib/upstashRustWasm';

/** Test-only protocol double for transport tests when the compiled Rust module is not built locally. */
export const upstashTestRustProtocol: UpstashRustProtocol = {
  buildCommand(command: UpstashCommand, key = '', value = '', ttlSeconds = 0, minimum = 0): Uint8Array {
    const script = "local current = tonumber(redis.call('GET', KEYS[1]) or '1'); local minimum = tonumber(ARGV[1]) or 1; if current < minimum then current = minimum end; current = current + 1; redis.call('SET', KEYS[1], tostring(current)); return current";
    const body = command === 'PING' ? ['PING']
      : command === 'GET' ? ['GET', key]
        : command === 'SET' ? ['SET', key, value, 'EX', Math.min(86_400, Math.max(1, Math.floor(ttlSeconds)))]
          : ['EVAL', script, 1, key, Math.max(1, Math.floor(minimum))];
    return new TextEncoder().encode(JSON.stringify(body));
  },

  validateResponse(command, status, rawPayload): UpstashRustResultCode {
    if (status === 401 || status === 403) return 1;
    if (status >= 300 && status < 400) return 2;
    if (status < 200 || status >= 300) return 3;
    if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) return 5;
    const payload = rawPayload as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(payload, 'error')) return 4;
    if (!Object.prototype.hasOwnProperty.call(payload, 'result')) return 5;
    const result = payload.result;
    if (command === 'PING') return result === 'PONG' ? 0 : 5;
    if (command === 'GET') return result === null || typeof result === 'string' ? 0 : 5;
    if (command === 'SET') return result === 'OK' ? 0 : 5;
    return typeof result === 'number' && Number.isSafeInteger(result) && result > 0 ? 0 : 5;
  },
};
