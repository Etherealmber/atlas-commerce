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


type CacheEntry = { expires: number; data: unknown };

const inflight = new Map<string, Promise<unknown>>();
const getCache = new Map<string, CacheEntry>();

/** Max entries to avoid unbounded memory on long sessions */
const MAX_CACHE = 80;

/**
 * Deduplicate concurrent identical GET requests and optionally cache successful
 * responses for `ttlMs` (fresh-only cache for low-volatility data).
 */
export function dedupedGet<T>(
  key: string,
  fetcher: () => Promise<T>,
  ttlMs = 0
): Promise<T> {
  if (ttlMs > 0) {
    const hit = getCache.get(key);
    if (hit && hit.expires > Date.now()) {
      // Keep frequently used entries rather than evicting by insertion order.
      getCache.delete(key);
      getCache.set(key, hit);
      return Promise.resolve(hit.data as T);
    }
    if (hit) getCache.delete(key);
  }
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;

  const p = fetcher()
    .then((data) => {
      if (ttlMs > 0 && inflight.get(key) === p) {
        // Remove expired entries before evicting a still-useful cached response.
        const now = Date.now();
        for (const [cachedKey, entry] of getCache) {
          if (entry.expires <= now) getCache.delete(cachedKey);
        }
        getCache.delete(key);
        if (getCache.size >= MAX_CACHE) {
          const first = getCache.keys().next().value;
          if (first != null) getCache.delete(first);
        }
        getCache.set(key, { expires: now + ttlMs, data });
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
  if (hit.expires <= Date.now()) { getCache.delete(key); return undefined; }
  getCache.delete(key);
  getCache.set(key, hit);
  return hit.data as T;
}

/** Drop cached GET entries (call after mutations that invalidate lists). */
export function invalidateGetCache(prefix?: string) {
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
