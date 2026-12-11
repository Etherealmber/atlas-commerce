/**
 * Minimal Upstash Redis REST client for the Worker shared read cache.
 *
 * Cloudflare Workers cannot use Redis's raw TCP protocol, so this uses the
 * provider's HTTPS REST endpoint. Callers treat failures as cache misses.
 */
export type UpstashRedisConfig = {
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
};

const REQUEST_TIMEOUT_MS = 1_500;
const MAX_RESPONSE_BYTES = 2_100_000;
const MAX_VALUE_BYTES = 2_000_000;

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

export class UpstashRedisRestCache {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async get(key: string): Promise<string | null> {
    const result = await this.command(['GET', key]);
    if (result === null) return null;
    if (typeof result !== 'string') throw new Error('upstash_cache_invalid_response');
    return result;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    if (new TextEncoder().encode(value).byteLength > MAX_VALUE_BYTES) return false;
    const ttl = Math.max(1, Math.floor(ttlSeconds));
    const result = await this.command(['SET', key, value, 'EX', ttl]);
    if (result !== 'OK') throw new Error('upstash_cache_invalid_response');
    return true;
  }

  /**
   * Atomically bump a global cache generation. `minimum` protects against an
   * isolate whose locally observed generation is ahead of a newly created or
   * recently restored Redis key.
   */
  async bumpGeneration(key: string, minimum: number): Promise<number> {
    const script = "local current = tonumber(redis.call('GET', KEYS[1]) or '1'); local minimum = tonumber(ARGV[1]) or 1; if current < minimum then current = minimum end; current = current + 1; redis.call('SET', KEYS[1], tostring(current)); return current";
    const result = await this.command(['EVAL', script, 1, key, Math.max(1, Math.floor(minimum))]);
    const value = Number(result);
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('upstash_cache_invalid_response');
    return value;
  }

  private async command(command: Array<string | number>): Promise<unknown> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await this.fetcher(this.url, {
        method: 'POST',
        // Manual mode refuses to follow a redirect, so the bearer token stays on the configured host.
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
        body: JSON.stringify(command),
      });
      if (!response.ok) throw new Error('upstash_cache_http_error');
      const body = await response.text();
      if (new TextEncoder().encode(body).byteLength > MAX_RESPONSE_BYTES) {
        throw new Error('upstash_cache_response_too_large');
      }
      let payload: { result?: unknown; error?: unknown };
      try {
        payload = JSON.parse(body) as { result?: unknown; error?: unknown };
      } catch {
        throw new Error('upstash_cache_invalid_response');
      }
      if (!payload || typeof payload !== 'object' || payload.error) {
        throw new Error('upstash_cache_command_failed');
      }
      return payload.result;
    } finally {
      clearTimeout(timeout);
    }
  }
}
