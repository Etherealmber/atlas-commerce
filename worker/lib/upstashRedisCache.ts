import { upstashRustProtocol, upstashRustProtocolReady } from './upstashRustWasm';

/**
 * Upstash Redis REST transport for the Worker shared read cache.
 *
 * Cloudflare Workers cannot use Redis raw TCP. Rust/WASM builds and validates
 * every Upstash command/response; the Worker supplies only platform HTTPS
 * `fetch`, response streaming, and abort handling. Cache failures remain misses.
 */
export type UpstashRedisConfig = {
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
};

export type UpstashFailureCategory =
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

const REQUEST_TIMEOUT_MS = 1_500;
const MAX_RESPONSE_BYTES = 2_100_000;
const MAX_VALUE_BYTES = 2_000_000;

export class UpstashRedisError extends Error {
  constructor(readonly category: UpstashFailureCategory) {
    super(`upstash_cache_${category}`);
    this.name = 'UpstashRedisError';
  }
}

export function upstashFailureCategory(error: unknown): UpstashFailureCategory {
  if (error instanceof UpstashRedisError) return error.category;
  const message = error instanceof Error ? error.message : '';
  const categories: UpstashFailureCategory[] = [
    'auth_rejected', 'redirect_rejected', 'http_error', 'command_error', 'invalid_response',
    'network_error', 'timeout', 'response_too_large', 'rust_core_unavailable',
  ];
  for (const category of categories) if (message === `upstash_cache_${category}`) return category;
  if (message === 'upstash_cache_rust_command_invalid' || message === 'upstash_cache_rust_core_allocation_failed') return 'invalid_response';
  return 'unknown';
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
        throw new UpstashRedisError('response_too_large');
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

/** Accept only the standard Upstash HTTPS REST endpoint; never follow redirects. */
export function upstashRedisConfig(env: UpstashRedisConfig | undefined): { url: string; token: string } | null {
  if (!env) return null;
  const token = String(env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  const rawUrl = String(env.UPSTASH_REDIS_REST_URL || '').trim();
  if (!token || !rawUrl) return null;

  try {
    const url = new URL(rawUrl);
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
    return { url: url.origin, token };
  } catch {
    return null;
  }
}

export function upstashRustReady(): boolean {
  return upstashRustProtocolReady();
}

export class UpstashRedisRestCache {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  /** Read-only connectivity check; it does not create or alter cache keys. */
  async ping(): Promise<boolean> {
    return (await this.command('PING')) === 'PONG';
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
  ): Promise<unknown> {
    let protocol;
    try {
      protocol = upstashRustProtocol();
    } catch {
      throw new UpstashRedisError('rust_core_unavailable');
    }

    let requestBody: string;
    try {
      requestBody = new TextDecoder().decode(protocol.buildCommand(command, key, value, ttlSeconds, minimum));
    } catch (error) {
      if (error instanceof UpstashRedisError) throw error;
      const category = upstashFailureCategory(error);
      throw new UpstashRedisError(category === 'unknown' ? 'invalid_response' : category);
    }

    const validate = (status: number, payload: unknown): number => {
      try {
        return protocol.validateResponse(command, status, payload);
      } catch {
        throw new UpstashRedisError('invalid_response');
      }
    };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await this.fetcher(this.url, {
          method: 'POST',
          // Manual mode refuses redirects, so the bearer token stays on the configured host.
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${this.token}`,
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          },
          body: requestBody,
        });
      } catch {
        throw new UpstashRedisError(controller.signal.aborted ? 'timeout' : 'network_error');
      }

      if (!response.ok) throw rustResponseError(validate(response.status, null));

      const body = await readResponseBody(response, controller);
      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch {
        throw new UpstashRedisError('invalid_response');
      }
      const result = validate(response.status, payload);
      if (result !== 0) throw rustResponseError(result);
      return (payload as { result: unknown }).result;
    } catch (error) {
      if (error instanceof UpstashRedisError) throw error;
      if (controller.signal.aborted) throw new UpstashRedisError('timeout');
      throw new UpstashRedisError('network_error');
    } finally {
      clearTimeout(timeout);
    }
  }
}

function rustResponseError(code: number): UpstashRedisError {
  switch (code) {
    case 1: return new UpstashRedisError('auth_rejected');
    case 2: return new UpstashRedisError('redirect_rejected');
    case 3: return new UpstashRedisError('http_error');
    case 4: return new UpstashRedisError('command_error');
    case 5: return new UpstashRedisError('invalid_response');
    default: return new UpstashRedisError('invalid_response');
  }
}
