/**
 * Shared read cache — memory first, then Cloudflare KV by default or opt-in
 * Upstash Redis REST for this cache layer only. Cache failures never break requests.
 *
 * Upstash is deliberately separate from CACHE's rate-limit, restore-job, and
 * operational uses. The explicit CACHE_BACKEND=upstash switch changes only
 * these read-through cache helpers; direct CACHE consumers remain on Cloudflare KV.
 */

import { currentDataScope, scopedKey } from './dataScope';
import {
  getRivetReadCacheValue,
  setRivetReadCacheValue,
  type RivetReadCacheClientFactory,
} from './rivetReadCache';
import {
  UpstashRedisError,
  UpstashRedisRestCache,
  upstashFailureCategory,
  upstashRedisConfig,
  upstashWasmReady,
  type UpstashDiagnostic,
  type UpstashFailureCategory,
  type UpstashRedisConfig,
} from './upstashRedisCache';

export type CacheProviderBindings = UpstashRedisConfig & {
  CACHE_BACKEND?: string;
  RIVET_READ_CACHE_BACKEND?: string;
  RIVET_ENDPOINT?: string;
  RIVET_TOKEN?: string;
};

export type CacheOperation = 'generation_read' | 'generation_bump' | 'cache_read' | 'cache_write';

export type CacheOperationFailure = {
  operation: CacheOperation;
  category: UpstashFailureCategory;
  at: string;
  diagnostic: UpstashDiagnostic;
};

type CacheBackend =
  | { kind: 'upstash'; identity: string; client: UpstashRedisRestCache }
  | { kind: 'kv'; identity: string; kv: KVNamespace }
  | { kind: 'memory'; identity: string };

export type CacheMetricsSnapshot = {
  backend: 'upstash' | 'cloudflare_kv' | 'memory';
  /** True when the optional Rust/WASM protocol is ready; false means Upstash uses JSON fallback. */
  wasmReady: boolean;
  /** Counters belong to this Worker isolate, not the whole deployment. */
  scope: 'worker_isolate';
  hits: number;
  misses: number;
  errors: number;
  /** Successful provider mutations: Redis SET/EVAL or Cloudflare KV put. */
  writes: number;
  write_errors: number;
  skipped_writes: number;
  /** Latest sanitized shared-cache failure observed by this isolate, if any. */
  last_failure: CacheOperationFailure | null;
};

type CacheMetricName = 'hits' | 'misses' | 'errors' | 'writes' | 'write_errors' | 'skipped_writes';
type CacheMetricCounts = Pick<CacheMetricsSnapshot, CacheMetricName>;
type CacheMetricState = CacheMetricCounts & Pick<CacheMetricsSnapshot, 'last_failure'>;
const cacheMetricsByBackend = new Map<string, CacheMetricState>();
const CACHE_METRICS_MAX_BACKENDS = 8;
const EMPTY_CACHE_METRICS: CacheMetricState = {
  hits: 0, misses: 0, errors: 0, writes: 0, write_errors: 0, skipped_writes: 0, last_failure: null,
};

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
const genReadsInFlight = new Map<string, number>();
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
      // a staged environment changes Redis databases. Protocol serialization
      // uses WASM when available and falls back to the TypeScript JSON path.
      return {
        kind: 'upstash',
        identity: `upstash:${new URL(config.url).hostname}`,
        client: new UpstashRedisRestCache(config.url, config.token),
      };
    }
    // Invalid credentials remain memory-only; never silently switch providers.
    return { kind: 'memory', identity: 'upstash-unconfigured' };
  }
  return kv && typeof (kv as any).get === 'function'
    ? { kind: 'kv', identity: 'cloudflare-kv', kv }
    : { kind: 'memory', identity: 'memory' };
}

function cacheMetricState(backend: CacheBackend): CacheMetricState {
  let counts = cacheMetricsByBackend.get(backend.identity);
  if (!counts) {
    if (cacheMetricsByBackend.size >= CACHE_METRICS_MAX_BACKENDS) {
      const oldest = cacheMetricsByBackend.keys().next().value;
      if (oldest) cacheMetricsByBackend.delete(oldest);
    }
    counts = { ...EMPTY_CACHE_METRICS };
    cacheMetricsByBackend.set(backend.identity, counts);
  }
  return counts;
}

function recordCacheMetric(backend: CacheBackend, metric: CacheMetricName): void {
  const counts = cacheMetricState(backend);
  counts[metric] = Math.min(Number.MAX_SAFE_INTEGER, counts[metric] + 1);
}

/** Retain only safe, allowlisted Upstash error metadata; never provider text or cache data. */
function recordUpstashFailure(backend: CacheBackend, operation: CacheOperation, error: unknown): void {
  if (backend.kind !== 'upstash') return;
  const category = upstashFailureCategory(error);
  const diagnostic: UpstashDiagnostic = error instanceof UpstashRedisError
    ? { ...error.diagnostic, credentialSource: 'worker_env' }
    : { stage: null, httpStatus: null, credentialSource: 'worker_env', reason: 'unknown_failure' };
  cacheMetricState(backend).last_failure = {
    operation,
    category,
    at: new Date().toISOString(),
    diagnostic,
  };
}

function clearUpstashFailure(backend: CacheBackend): void {
  if (backend.kind !== 'upstash') return;
  const counts = cacheMetricsByBackend.get(backend.identity);
  if (counts) counts.last_failure = null;
}

/** Aggregate counters and safe failure labels only; never include keys, values, tokens, or upstream text. */
export function getCacheMetrics(kv: KVNamespace | undefined, env?: CacheProviderBindings): CacheMetricsSnapshot {
  const backend = cacheBackend(kv, env);
  const backendName: CacheMetricsSnapshot['backend'] = backend.kind === 'kv' ? 'cloudflare_kv' : backend.kind;
  const counts = cacheMetricsByBackend.get(backend.identity) || EMPTY_CACHE_METRICS;
  return { backend: backendName, wasmReady: upstashWasmReady(), scope: 'worker_isolate', ...counts };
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

function trimGenerationRevisions(exceptKey?: string): void {
  for (const oldKey of genBumpRevisions.keys()) {
    if (genBumpRevisions.size <= 80) break;
    if (oldKey !== exceptKey && !genBumpsInFlight.has(oldKey) && !genReadsInFlight.has(oldKey)) {
      genBumpRevisions.delete(oldKey);
    }
  }
}

function beginGenerationRead(key: string): number {
  const revision = genBumpRevisions.get(key) || 0;
  genReadsInFlight.set(key, (genReadsInFlight.get(key) || 0) + 1);
  return revision;
}

function endGenerationRead(key: string): void {
  const reads = genReadsInFlight.get(key) || 0;
  if (reads <= 1) genReadsInFlight.delete(key);
  else genReadsInFlight.set(key, reads - 1);
  trimGenerationRevisions();
}

function generationReadIsCurrent(key: string, revision: number): boolean {
  return (genBumpRevisions.get(key) || 0) === revision
    && !genBumpsInFlight.has(key)
    && failedGenerationFloor(key) === null;
}

function nextBumpRevision(key: string): number {
  const revision = (genBumpRevisions.get(key) || 0) + 1;
  genBumpRevisions.set(key, revision);
  trimGenerationRevisions(key);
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
    const revision = beginGenerationRead(memoKey);
    try {
      const raw = await backend.client.get(scopedKey(GEN_KEY));
      // A business mutation may have advanced or failed the generation while
      // this request was in flight. Its older remote response must not win.
      if (!generationReadIsCurrent(memoKey, revision)) return null;
      const value = parseGeneration(raw);
      if (value === null) {
        recordCacheMetric(backend, 'errors');
        recordUpstashFailure(backend, 'generation_read', new UpstashRedisError('invalid_response', {
          stage: 'response', reason: 'invalid_response',
        }));
        memGens.delete(memoKey);
        return null;
      }
      clearUpstashFailure(backend);
      rememberGeneration(memoKey, value);
      return value;
    } catch (error) {
      // Do not let a stale failure erase a generation installed by a newer bump.
      if (!generationReadIsCurrent(memoKey, revision)) return null;
      // Never turn an unavailable generation into a potentially stale `g1`
      // lookup (or reuse an expired local memo) for this operation.
      recordCacheMetric(backend, 'errors');
      recordUpstashFailure(backend, 'generation_read', error);
      memGens.delete(memoKey);
      return null;
    } finally {
      endGenerationRead(memoKey);
    }
  }

  if (backend.kind !== 'kv' || !canKvRead()) {
    memGens.delete(memoKey);
    return null;
  }
  const revision = beginGenerationRead(memoKey);
  try {
    kvReadBudget++;
    const raw = await backend.kv.get(GEN_KEY, 'text');
    if (!generationReadIsCurrent(memoKey, revision)) return null;
    const value = parseGeneration(raw);
    if (value === null) {
      recordCacheMetric(backend, 'errors');
      memGens.delete(memoKey);
      return null;
    }
    rememberGeneration(memoKey, value);
    return value;
  } catch {
    if (!generationReadIsCurrent(memoKey, revision)) return null;
    recordCacheMetric(backend, 'errors');
    memGens.delete(memoKey);
    return null;
  } finally {
    endGenerationRead(memoKey);
  }
}

export async function bumpCacheGen(
  kv: KVNamespace | undefined,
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
    recordCacheMetric(backend, 'skipped_writes');
    failedGenBumps.delete(memoKey);
    bumpKnownLocalGenerations(generationScope(), memoKey);
    rememberGeneration(memoKey, minimum + 1);
    return;
  }

  const revision = nextBumpRevision(memoKey);
  // A concurrent bump cannot be safely collapsed without risking a reused
  // generation. Keep reads bypassed until a later bump publishes a new one.
  if (genBumpsInFlight.has(memoKey)) {
    recordCacheMetric(backend, 'skipped_writes');
    markGenerationBumpFailed(memoKey, minimum + 1);
    return;
  }
  genBumpsInFlight.add(memoKey);
  memGens.delete(memoKey);
  let writeAttempted = false;
  try {
    if (backend.kind === 'upstash') {
      writeAttempted = true;
      const remote = await backend.client.bumpGeneration(scopedKey(GEN_KEY), minimum);
      clearUpstashFailure(backend);
      recordCacheMetric(backend, 'writes');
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
      recordCacheMetric(backend, 'skipped_writes');
      markGenerationBumpFailed(memoKey, minimum + 1);
      return;
    }
    if (!canKvRead()) {
      recordCacheMetric(backend, 'skipped_writes');
      markGenerationBumpFailed(memoKey, minimum + 1);
      return;
    }

    // KV has no atomic increment. Read the latest shared generation before
    // choosing a new one so a stale local memo cannot reuse an older version.
    kvReadBudget++;
    const currentShared = parseGeneration(await backend.kv.get(GEN_KEY, 'text'));
    if (currentShared === null) {
      recordCacheMetric(backend, 'errors');
      markGenerationBumpFailed(memoKey, minimum + 1);
      return;
    }
    const next = Math.max(currentShared, minimum) + 1;
    if (!Number.isSafeInteger(next)) {
      recordCacheMetric(backend, 'errors');
      markGenerationBumpFailed(memoKey, minimum + 1);
      return;
    }
    kvWriteBudget++;
    lastGenKvWrite = now;
    writeAttempted = true;
    await backend.kv.put(GEN_KEY, String(next), { expirationTtl: 86400 * 30 });
    recordCacheMetric(backend, 'writes');
    if (genBumpRevisions.get(memoKey) === revision) {
      failedGenBumps.delete(memoKey);
      rememberGeneration(memoKey, next);
    } else {
      markGenerationBumpFailed(memoKey, next + 1);
    }
  } catch (error) {
    recordCacheMetric(backend, 'errors');
    if (backend.kind === 'upstash') recordUpstashFailure(backend, 'generation_bump', error);
    if (writeAttempted) recordCacheMetric(backend, 'write_errors');
    // Cache invalidation is best-effort, but the old generation must not be
    // reused locally after a possibly partial shared write.
    markGenerationBumpFailed(memoKey, minimum + 1);
  } finally {
    genBumpsInFlight.delete(memoKey);
  }
}

export async function kvGetJson<T>(
  kv: KVNamespace | undefined,
  key: string,
  env?: CacheProviderBindings,
  rivetFactory?: RivetReadCacheClientFactory,
): Promise<T | null> {
  const backend = cacheBackend(kv, env);
  const localKey = `${backend.identity}:${key}`;
  const hit = memGet<T>(localKey);
  if (hit != null) {
    recordCacheMetric(backend, 'hits');
    return hit;
  }

  try {
    let raw: string | null = null;
    if (backend.kind === 'upstash') {
      // Rivet serves hot shared reads first; Upstash remains the fallback and
      // the source of the generation used in the versioned key.
      const sharedKey = scopedKey(key);
      const rivet = await getRivetReadCacheValue(env, sharedKey, rivetFactory);
      if (rivet.hit) {
        let parsedRivet: T | null = null;
        try {
          const candidate = JSON.parse(rivet.value) as T;
          if (candidate != null) parsedRivet = candidate;
        } catch { /* malformed Rivet value: fall back to Upstash */ }
        if (parsedRivet != null) {
          recordCacheMetric(backend, 'hits');
          memPut(localKey, parsedRivet, DEFAULT_CACHE_TTL);
          return parsedRivet;
        }
      }
      raw = await backend.client.get(sharedKey);
      clearUpstashFailure(backend);
    } else if (backend.kind === 'kv' && canKvRead()) {
      kvReadBudget++;
      raw = await backend.kv.get(key, 'text');
    }
    if (!raw) {
      recordCacheMetric(backend, 'misses');
      return null;
    }
    let parsed: T;
    try {
      parsed = JSON.parse(raw) as T;
    } catch (error) {
      if (backend.kind === 'upstash') {
        throw new UpstashRedisError('invalid_response', { stage: 'response', reason: 'cache_value_json_invalid' });
      }
      throw error;
    }
    if (parsed == null) {
      recordCacheMetric(backend, 'misses');
      return null;
    }
    recordCacheMetric(backend, 'hits');
    memPut(localKey, parsed, DEFAULT_CACHE_TTL);
    return parsed;
  } catch (error) {
    recordCacheMetric(backend, 'errors');
    if (backend.kind === 'upstash') recordUpstashFailure(backend, 'cache_read', error);
    recordCacheMetric(backend, 'misses');
    return null;
  }
}

export async function kvPutJson(
  kv: KVNamespace | undefined,
  key: string,
  value: unknown,
  ttlSeconds: number,
  env?: CacheProviderBindings,
  rivetFactory?: RivetReadCacheClientFactory,
): Promise<void> {
  const ttl = Math.max(60, Math.min(86400, Math.floor(ttlSeconds || DEFAULT_CACHE_TTL)));
  const backend = cacheBackend(kv, env);
  const localKey = `${backend.identity}:${key}`;
  memPut(localKey, value, ttl);

  if (backend.kind === 'memory') {
    recordCacheMetric(backend, 'skipped_writes');
    return;
  }

  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    recordCacheMetric(backend, 'errors');
    recordCacheMetric(backend, 'skipped_writes');
    return;
  }
  if (serialized === undefined) {
    recordCacheMetric(backend, 'skipped_writes');
    return;
  }

  if (backend.kind === 'upstash') {
    const sharedKey = scopedKey(key);
    // Write both providers in parallel: Rivet is the fast shared read layer,
    // Upstash stays the invalidation source and fallback.
    const rivetWrite = setRivetReadCacheValue(env, sharedKey, serialized, ttl, rivetFactory);
    try {
      const written = await backend.client.set(sharedKey, serialized, ttl);
      if (written) clearUpstashFailure(backend);
      recordCacheMetric(backend, written ? 'writes' : 'skipped_writes');
    } catch (error) {
      recordCacheMetric(backend, 'errors');
      recordCacheMetric(backend, 'write_errors');
      recordUpstashFailure(backend, 'cache_write', error);
      /* Cache writes are best-effort; the application response remains authoritative. */
    }
    await rivetWrite;
    return;
  }

  // Skip most KV writes under free tier — memory covers same-isolate traffic.
  if (!canKvWrite()) {
    recordCacheMetric(backend, 'skipped_writes');
    return;
  }
  // Only persist "heavy" shared keys to KV (dashboard / settings), not every product list variant.
  const shared = key.includes('dash') || key.includes('settings') || key === GEN_KEY;
  if (!shared && kvWriteBudget > KV_WRITE_SOFT_CAP / 2) {
    recordCacheMetric(backend, 'skipped_writes');
    return;
  }
  try {
    kvWriteBudget++;
    await backend.kv.put(key, serialized, { expirationTtl: ttl });
    recordCacheMetric(backend, 'writes');
  } catch {
    recordCacheMetric(backend, 'errors');
    recordCacheMetric(backend, 'write_errors');
  }
}

export async function settingsCacheKey(kv?: KVNamespace, env?: CacheProviderBindings): Promise<string | null> {
  const g = await getCacheGen(kv, env);
  if (g === null) {
    recordCacheMetric(cacheBackend(kv, env), 'misses');
    return null;
  }
  return `${SETTINGS_BASE}:g${g}`;
}

export function hasLiveCache(env: {
  CACHE?: KVNamespace;
  CACHE_BACKEND?: string;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  UPSTASH_REDIS_REST_READONLY_TOKEN?: string;
} | undefined): boolean {
  if (!env) return false;
  return cacheBackend(env.CACHE, env).kind !== 'memory';
}

export async function doCacheGet<T>(
  kv: KVNamespace | undefined,
  key: string,
  ttlSeconds: number,
  env?: CacheProviderBindings,
  generationSnapshot?: number | null,
  rivetFactory?: RivetReadCacheClientFactory,
): Promise<T | null> {
  // Generic cache traffic is served by isolate memory / the selected shared
  // cache provider. Routes may pass a generation captured before their D1 read.
  const backend = cacheBackend(kv, env);
  const generation = generationSnapshot === undefined
    ? await getCacheGen(kv, env)
    : generationSnapshot;
  if (generation === null) {
    recordCacheMetric(backend, 'misses');
    return null;
  }
  const memKey = `${key}:g${generation}`;
  const hit = await kvGetJson<T>(kv, memKey, env, rivetFactory);
  if (hit != null) memPut(`${backend.identity}:${memKey}`, hit, ttlSeconds);
  return hit;
}

export async function doCachePut(
  kv: KVNamespace | undefined,
  key: string,
  value: unknown,
  ttlSeconds: number,
  generation: number | null,
  env?: CacheProviderBindings,
  rivetFactory?: RivetReadCacheClientFactory,
): Promise<void> {
  const ttl = Math.max(30, Math.min(3600, Math.floor(ttlSeconds || DEFAULT_CACHE_TTL)));
  if (generation === null || !Number.isSafeInteger(generation) || generation < 1) {
    recordCacheMetric(cacheBackend(kv, env), 'skipped_writes');
    return;
  }
  const memKey = `${key}:g${generation}`;
  await kvPutJson(kv, memKey, value, ttl, env, rivetFactory);
}

export async function invalidateDashboardCache(
  kv: KVNamespace | undefined,
  env?: CacheProviderBindings,
): Promise<void> {
  await bumpCacheGen(kv, env);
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
