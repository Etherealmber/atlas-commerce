/**
 * Shared read cache — memory first, then Cloudflare KV by default or opt-in
 * Upstash Redis REST for this cache layer only. Cache failures never break requests.
 *
 * Upstash is deliberately separate from CACHE's rate-limit, restore-job, and
 * operational uses. The explicit CACHE_BACKEND=upstash switch changes only
 * these read-through cache helpers; direct CACHE consumers remain on Cloudflare KV.
 */

import { currentDataScope, scopedKey } from './dataScope';
import { UpstashRedisRestCache, upstashRedisConfig, type UpstashRedisConfig } from './upstashRedisCache';

export type CacheProviderBindings = UpstashRedisConfig & {
  CACHE_BACKEND?: string;
};

type CacheBackend =
  | { kind: 'upstash'; identity: string; client: UpstashRedisRestCache }
  | { kind: 'kv'; identity: string; kv: KVNamespace }
  | { kind: 'memory'; identity: string };

const GEN_KEY = 'cache:gen';
const SETTINGS_BASE = 'settings';
const PRODUCTS_PREFIX = 'products:';

/** Default TTL (seconds). Longer = fewer refreshes. */
export const DEFAULT_CACHE_TTL = 1800; // 30 min

/** Memory store: key → { value, expMs } */
const memStore = new Map<string, { value: unknown; exp: number }>();
const MEM_MAX = 80;

/** Generation memo per data scope and selected backend. */
const memGens = new Map<string, { value: number; fetchedAt: number }>();
/** Failed invalidations leave shared cache reads/writes disabled until a later bump succeeds. */
const failedGenBumps = new Map<string, number>();
const genBumpsInFlight = new Set<string>();
const genBumpRevisions = new Map<string, number>();
const MEM_GEN_MS = 120_000; // 2 min before re-reading the shared cache generation

let lastGenKvWrite = 0;
const GEN_KV_WRITE_MIN_MS = 45_000; // at most ~2 gen writes / minute

let kvReadBudget = 0;
let kvWriteBudget = 0;
let budgetWindowStart = Date.now();
/** Soft daily-ish budgets per isolate (reset every hour of isolate life) */
const KV_READ_SOFT_CAP = 800; // per hour / isolate
const KV_WRITE_SOFT_CAP = 40;

function rollBudget() {
  const now = Date.now();
  if (now - budgetWindowStart > 3_600_000) {
    kvReadBudget = 0;
    kvWriteBudget = 0;
    budgetWindowStart = now;
  }
}

function canKvRead(): boolean {
  rollBudget();
  return kvReadBudget < KV_READ_SOFT_CAP;
}

function canKvWrite(): boolean {
  rollBudget();
  return kvWriteBudget < KV_WRITE_SOFT_CAP;
}

function cacheBackend(kv: KVNamespace | undefined, env?: CacheProviderBindings): CacheBackend {
  if (String(env?.CACHE_BACKEND || '').trim().toLowerCase() === 'upstash') {
    const config = upstashRedisConfig(env);
    if (config) {
      // The non-secret endpoint host namespaces in-isolate cache entries if
      // a staged environment changes Redis databases.
      return {
        kind: 'upstash',
        identity: `upstash:${new URL(config.url).hostname}`,
        client: new UpstashRedisRestCache(config.url, config.token),
      };
    }
    // Explicit Upstash selection with invalid/missing credentials is memory-only;
    // do not silently use KV and hide a broken staging configuration.
    return { kind: 'memory', identity: 'upstash-unconfigured' };
  }
  return kv ? { kind: 'kv', identity: 'cloudflare-kv', kv } : { kind: 'memory', identity: 'memory' };
}

function generationScope(): string {
  // Keep demo generations isolated; the selected backend is added separately
  // to each local generation memo key.
  return currentDataScope();
}

function generationMemoKey(backend: CacheBackend, scope: string): string {
  return `${backend.identity}|${scope}`;
}

function parseGeneration(raw: string | null): number | null {
  if (raw === null) return 1;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function rememberGeneration(key: string, value: number): void {
  memGens.set(key, { value, fetchedAt: Date.now() });
  if (memGens.size > 80) {
    const oldest = memGens.keys().next().value;
    if (oldest) memGens.delete(oldest);
  }
}

function failedGenerationFloor(key: string): number | null {
  return failedGenBumps.get(key) ?? null;
}

function markGenerationBumpFailed(key: string, floor: number): void {
  memGens.delete(key);
  failedGenBumps.set(key, Math.max(failedGenerationFloor(key) || 1, floor));
}

function nextBumpRevision(key: string): number {
  const revision = (genBumpRevisions.get(key) || 0) + 1;
  genBumpRevisions.set(key, revision);
  if (genBumpRevisions.size > 80) {
    for (const oldKey of genBumpRevisions.keys()) {
      if (oldKey !== key && !genBumpsInFlight.has(oldKey)) {
        genBumpRevisions.delete(oldKey);
        break;
      }
    }
  }
  return revision;
}

function bumpKnownLocalGenerations(scope: string, exceptKey: string): void {
  const suffix = `|${scope}`;
  for (const [key, generation] of memGens) {
    if (key === exceptKey || !key.endsWith(suffix) || failedGenerationFloor(key) !== null) continue;
    if (genBumpsInFlight.has(key)) {
      nextBumpRevision(key);
      markGenerationBumpFailed(key, generation.value + 1);
      continue;
    }
    rememberGeneration(key, generation.value + 1);
  }
}

function memGet<T>(rawKey: string): T | null {
  const key = scopedKey(rawKey);
  const e = memStore.get(key);
  if (!e) return null;
  if (Date.now() > e.exp) {
    memStore.delete(key);
    return null;
  }
  return e.value as T;
}

function memPut(rawKey: string, value: unknown, ttlSeconds: number) {
  const key = scopedKey(rawKey);
  const ttl = Math.max(30, Math.min(86400, Math.floor(ttlSeconds || DEFAULT_CACHE_TTL)));
  memStore.set(key, { value, exp: Date.now() + ttl * 1000 });
  if (memStore.size > MEM_MAX) {
    // drop oldest-ish (Map insertion order)
    const first = memStore.keys().next().value;
    if (first) memStore.delete(first);
  }
}

function memDelPrefix(rawPrefix: string) {
  const prefix = scopedKey(rawPrefix);
  // oxlint-disable-next-line unicorn/no-useless-spread -- snapshot on purpose: keys are deleted during the loop
  for (const k of [...memStore.keys()]) {
    if (k.startsWith(prefix)) memStore.delete(k);
  }
}

export async function getCacheGen(kv: KVNamespace | undefined, env?: CacheProviderBindings): Promise<number | null> {
  const now = Date.now();
  const backend = cacheBackend(kv, env);
  const memoKey = generationMemoKey(backend, generationScope());
  if (genBumpsInFlight.has(memoKey) || failedGenerationFloor(memoKey) !== null) return null;
  const memGen = memGens.get(memoKey) || null;
  if (memGen && now - memGen.fetchedAt < MEM_GEN_MS) return memGen.value;

  if (backend.kind === 'memory') return memGen?.value || 1;

  if (backend.kind === 'upstash') {
    try {
      const value = parseGeneration(await backend.client.get(scopedKey(GEN_KEY)));
      if (value === null) {
        memGens.delete(memoKey);
        return null;
      }
      rememberGeneration(memoKey, value);
      return value;
    } catch {
      // Never turn an unavailable generation into a potentially stale `g1`
      // lookup (or reuse an expired local memo) for this operation.
      memGens.delete(memoKey);
      return null;
    }
  }

  if (backend.kind !== 'kv' || !canKvRead()) {
    memGens.delete(memoKey);
    return null;
  }
  try {
    kvReadBudget++;
    const value = parseGeneration(await backend.kv.get(GEN_KEY, 'text'));
    if (value === null) {
      memGens.delete(memoKey);
      return null;
    }
    rememberGeneration(memoKey, value);
    return value;
  } catch {
    memGens.delete(memoKey);
    return null;
  }
}

export async function bumpCacheGen(
  kv: KVNamespace | undefined,
  _hub?: DurableObjectNamespace,
  env?: CacheProviderBindings,
): Promise<void> {
  const backend = cacheBackend(kv, env);
  const memoKey = generationMemoKey(backend, generationScope());
  const current = memGens.get(memoKey)?.value || 1;
  const failedFloor = failedGenerationFloor(memoKey) || 1;
  const minimum = Math.max(current, failedFloor);

  // Drop versioned memory keys so this isolate sees fresh data.
  const localPrefix = `${backend.identity}:`;
  memDelPrefix(`${localPrefix}dash`);
  memDelPrefix(`${localPrefix}nav-badges`);
  memDelPrefix(`${localPrefix}settings`);
  memDelPrefix(`${localPrefix}${PRODUCTS_PREFIX}`);
  memDelPrefix(`${localPrefix}g`);

  if (backend.kind === 'memory') {
    failedGenBumps.delete(memoKey);
    bumpKnownLocalGenerations(generationScope(), memoKey);
    rememberGeneration(memoKey, minimum + 1);
    return;
  }

  const revision = nextBumpRevision(memoKey);
  // A concurrent bump cannot be safely collapsed without risking a reused
  // generation. Keep reads bypassed until a later bump publishes a new one.
  if (genBumpsInFlight.has(memoKey)) {
    markGenerationBumpFailed(memoKey, minimum + 1);
    return;
  }
  genBumpsInFlight.add(memoKey);
  memGens.delete(memoKey);
  try {
    if (backend.kind === 'upstash') {
      const remote = await backend.client.bumpGeneration(scopedKey(GEN_KEY), minimum);
      if (genBumpRevisions.get(memoKey) === revision) {
        failedGenBumps.delete(memoKey);
        rememberGeneration(memoKey, remote);
      } else {
        markGenerationBumpFailed(memoKey, Math.max(remote, failedGenerationFloor(memoKey) || 1) + 1);
      }
      return;
    }

    if (backend.kind !== 'kv') return;
    const now = Date.now();
    if (!canKvWrite() || now - lastGenKvWrite < GEN_KV_WRITE_MIN_MS) {
      markGenerationBumpFailed(memoKey, minimum + 1);
      return;
    }
    if (!canKvRead()) {
      markGenerationBumpFailed(memoKey, minimum + 1);
      return;
    }

    // KV has no atomic increment. Read the latest shared generation before
    // choosing a new one so a stale local memo cannot reuse an older version.
    kvReadBudget++;
    const currentShared = parseGeneration(await backend.kv.get(GEN_KEY, 'text'));
    if (currentShared === null) {
      markGenerationBumpFailed(memoKey, minimum + 1);
      return;
    }
    const next = Math.max(currentShared, minimum) + 1;
    if (!Number.isSafeInteger(next)) {
      markGenerationBumpFailed(memoKey, minimum + 1);
      return;
    }
    kvWriteBudget++;
    lastGenKvWrite = now;
    await backend.kv.put(GEN_KEY, String(next), { expirationTtl: 86400 * 30 });
    if (genBumpRevisions.get(memoKey) === revision) {
      failedGenBumps.delete(memoKey);
      rememberGeneration(memoKey, next);
    } else {
      markGenerationBumpFailed(memoKey, next + 1);
    }
  } catch {
    // Cache invalidation is best-effort, but the old generation must not be
    // reused locally after a possibly partial shared write.
    markGenerationBumpFailed(memoKey, minimum + 1);
  } finally {
    genBumpsInFlight.delete(memoKey);
  }
}

export async function kvGetJson<T>(kv: KVNamespace | undefined, key: string, env?: CacheProviderBindings): Promise<T | null> {
  const backend = cacheBackend(kv, env);
  const localKey = `${backend.identity}:${key}`;
  const hit = memGet<T>(localKey);
  if (hit != null) return hit;

  try {
    let raw: string | null = null;
    if (backend.kind === 'upstash') raw = await backend.client.get(scopedKey(key));
    else if (backend.kind === 'kv' && canKvRead()) {
      kvReadBudget++;
      raw = await backend.kv.get(key, 'text');
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    memPut(localKey, parsed, DEFAULT_CACHE_TTL);
    return parsed;
  } catch {
    return null;
  }
}

export async function kvPutJson(
  kv: KVNamespace | undefined,
  key: string,
  value: unknown,
  ttlSeconds: number,
  env?: CacheProviderBindings,
): Promise<void> {
  const ttl = Math.max(60, Math.min(86400, Math.floor(ttlSeconds || DEFAULT_CACHE_TTL)));
  const backend = cacheBackend(kv, env);
  const localKey = `${backend.identity}:${key}`;
  memPut(localKey, value, ttl);

  if (backend.kind === 'upstash') {
    try {
      await backend.client.set(scopedKey(key), JSON.stringify(value), ttl);
    } catch {
      /* Cache writes are best-effort; the application response remains authoritative. */
    }
    return;
  }

  // Skip most KV writes under free tier — memory covers same-isolate traffic.
  if (backend.kind !== 'kv' || !canKvWrite()) return;
  // Only persist "heavy" shared keys to KV (dashboard / settings), not every product list variant.
  const shared = key.includes('dash') || key.includes('settings') || key === GEN_KEY;
  if (!shared && kvWriteBudget > KV_WRITE_SOFT_CAP / 2) return;
  try {
    kvWriteBudget++;
    await backend.kv.put(key, JSON.stringify(value), { expirationTtl: ttl });
  } catch {
    /* ignore */
  }
}

export async function settingsCacheKey(kv?: KVNamespace, env?: CacheProviderBindings): Promise<string | null> {
  const g = await getCacheGen(kv, env);
  return g === null ? null : `${SETTINGS_BASE}:g${g}`;
}

export function hasLiveCache(env: {
  MOBILE_HUB?: DurableObjectNamespace;
  CACHE?: KVNamespace;
  CACHE_BACKEND?: string;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
} | undefined): boolean {
  if (!env) return false;
  if (env.MOBILE_HUB && typeof (env.MOBILE_HUB as any).get === 'function') return true;
  if (env.CACHE && typeof (env.CACHE as any).get === 'function') return true;
  return String(env.CACHE_BACKEND || '').trim().toLowerCase() === 'upstash' && !!upstashRedisConfig(env);
}

export async function doCacheGet<T>(
  _hub: DurableObjectNamespace | undefined,
  kv: KVNamespace | undefined,
  key: string,
  ttlSeconds: number,
  env?: CacheProviderBindings,
): Promise<T | null> {
  // Generic cache traffic is served by isolate memory / the selected shared
  // cache. Routing every cache hit through a shared DO multiplies DO traffic.
  const backend = cacheBackend(kv, env);
  const generation = await getCacheGen(kv, env);
  if (generation === null) return null;
  const memKey = `${key}:g${generation}`;
  const hit = await kvGetJson<T>(kv, memKey, env);
  if (hit != null) memPut(`${backend.identity}:${memKey}`, hit, ttlSeconds);
  return hit;
}

export async function doCachePut(
  _hub: DurableObjectNamespace | undefined,
  kv: KVNamespace | undefined,
  key: string,
  value: unknown,
  ttlSeconds: number,
  env?: CacheProviderBindings,
): Promise<void> {
  const ttl = Math.max(30, Math.min(3600, Math.floor(ttlSeconds || DEFAULT_CACHE_TTL)));
  const generation = await getCacheGen(kv, env);
  if (generation === null) return;
  const memKey = `${key}:g${generation}`;
  await kvPutJson(kv, memKey, value, ttl, env);
}

export async function invalidateDashboardCache(
  kv: KVNamespace | undefined,
  hub?: DurableObjectNamespace,
  env?: CacheProviderBindings,
): Promise<void> {
  await bumpCacheGen(kv, hub, env);
}


const refreshWindows = new Map<string, number[]>();

/**
 * In-isolate sliding-window refresh limit (0 D1 reads, 0 KV writes).
 * Blocks runaway refresh loops / F5 spam while allowing generous normal
 * Android & desktop bursts (default 45 refreshes / 60s per user+endpoint).
 */
export function checkRefreshLimit(
  rawBucketKey: string,
  maxPerMinute = 45,
  windowMs = 60_000,
): { ok: true; remaining: number } | { ok: false; retryAfter: number } {
  const bucketKey = scopedKey(rawBucketKey);
  const now = Date.now();
  const cutoff = now - windowMs;
  let stamps = refreshWindows.get(bucketKey);
  if (stamps) {
    let keepFrom = 0;
    while (keepFrom < stamps.length && stamps[keepFrom] <= cutoff) keepFrom += 1;
    if (keepFrom > 0) stamps = stamps.slice(keepFrom);
  } else {
    stamps = [];
  }
  if (stamps.length >= maxPerMinute) {
    const oldest = stamps[0] || now;
    const retryAfter = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    refreshWindows.set(bucketKey, stamps);
    return { ok: false, retryAfter };
  }
  stamps.push(now);
  refreshWindows.set(bucketKey, stamps);
  if (refreshWindows.size > 500) {
    const first = refreshWindows.keys().next().value;
    if (first) refreshWindows.delete(first);
  }
  return { ok: true, remaining: Math.max(0, maxPerMinute - stamps.length) };
}
