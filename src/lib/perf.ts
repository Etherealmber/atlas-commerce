/**
 * Frontend performance helpers — debounce, in-flight request dedupe, short GET cache.
 * Keep dependencies zero (no React Query required on free-tier stack).
 */
import { useEffect, useState } from 'react';

/** Debounce a value (search boxes, autocomplete). Default 300ms. */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(t);
  }, [value, delayMs]);
  return debounced;
}


type CacheEntry = { expires: number; staleUntil: number; data: unknown };

const inflight = new Map<string, Promise<unknown>>();
const getCache = new Map<string, CacheEntry>();

/** Max entries to avoid unbounded memory on long sessions */
const MAX_CACHE = 80;
/** Bumped on invalidation so an older in-flight response cannot refill the cache. */
let cacheEpoch = 0;

function storeCache(key: string, data: unknown, ttlMs: number, staleMs: number): void {
  const now = Date.now();
  // Remove expired (including stale) entries before evicting a still-useful response.
  for (const [cachedKey, entry] of getCache) {
    if (entry.staleUntil <= now) getCache.delete(cachedKey);
  }
  getCache.delete(key);
  if (getCache.size >= MAX_CACHE) {
    const first = getCache.keys().next().value;
    if (first != null) getCache.delete(first);
  }
  getCache.set(key, {
    expires: now + ttlMs,
    staleUntil: now + ttlMs + Math.max(0, staleMs),
    data,
  });
}

/**
 * Deduplicate concurrent identical GET requests and cache successful responses.
 * Fresh entries are returned directly for `ttlMs`. When `staleMs > 0`, a stale
 * entry is still returned immediately while one background refresh updates the
 * cache for the next visit (stale-while-revalidate).
 */
export function dedupedGet<T>(
  key: string,
  fetcher: () => Promise<T>,
  ttlMs = 0,
  staleMs = 0
): Promise<T> {
  if (ttlMs > 0) {
    const hit = getCache.get(key);
    if (hit) {
      const now = Date.now();
      if (hit.expires > now) {
        // Keep frequently used entries rather than evicting by insertion order.
        getCache.delete(key);
        getCache.set(key, hit);
        return Promise.resolve(hit.data as T);
      }
      if (staleMs > 0 && hit.staleUntil > now) {
        getCache.delete(key);
        getCache.set(key, hit);
        if (!inflight.has(key)) {
          const epoch = cacheEpoch;
          const p = Promise.resolve()
            .then(fetcher)
            .then((data) => {
              if (epoch === cacheEpoch && inflight.get(key) === p) {
                storeCache(key, data, ttlMs, staleMs);
              }
              return data;
            })
            .catch(() => hit.data as T)
            .finally(() => {
              if (inflight.get(key) === p) inflight.delete(key);
            });
          inflight.set(key, p as Promise<unknown>);
        }
        return Promise.resolve(hit.data as T);
      }
      if (hit.staleUntil <= now) getCache.delete(key);
    }
  }
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;

  const epoch = cacheEpoch;
  const p = fetcher()
    .then((data) => {
      if (ttlMs > 0 && epoch === cacheEpoch && inflight.get(key) === p) {
        storeCache(key, data, ttlMs, staleMs);
      }
      return data;
    })
    .finally(() => {
      if (inflight.get(key) === p) inflight.delete(key);
    });

  inflight.set(key, p);
  return p;
}

/** Read only a still-fresh entry; callers must use the same session-scoped key. */
export function peekFreshGet<T>(key: string): T | undefined {
  const hit = getCache.get(key);
  if (!hit) return undefined;
  if (hit.expires <= Date.now()) {
    if (hit.staleUntil <= Date.now()) getCache.delete(key);
    return undefined;
  }
  getCache.delete(key);
  getCache.set(key, hit);
  return hit.data as T;
}

/** Drop cached GET entries (call after mutations that invalidate lists). */
export function invalidateGetCache(prefix?: string) {
  cacheEpoch += 1;
  if (!prefix) {
    getCache.clear();
    inflight.clear();
    return;
  }
  // oxlint-disable-next-line unicorn/no-useless-spread -- snapshot on purpose: keys are deleted during the loop
  for (const k of [...getCache.keys()]) {
    if (k.startsWith(prefix)) getCache.delete(k);
  }
  for (const k of inflight.keys()) {
    if (k.startsWith(prefix)) inflight.delete(k);
  }
}
