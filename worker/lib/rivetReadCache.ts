import { createClient } from 'rivetkit/client';
import type { Env } from '../env';
import { rivetConfig, type RivetClientConfig } from './rivetConfig';

/**
 * Shared read cache backed by the Rivet `readCache` Actor.
 *
 * Upstash still owns cache generations (invalidation) and remains the fallback
 * read/write store. Entries here are versioned keys (`key:gN`) and short TTLs;
 * no Actor deletion is needed when a generation bumps.
 */
export const RIVET_READ_CACHE_ACTOR_KEY = ['atlas-read-cache-v1'] as const;
export const RIVET_READ_CACHE_MAX_BYTES = 200_000;
export const RIVET_READ_CACHE_FAILURE_COOLDOWN_MS = 60_000;
const MAX_KEY_LENGTH = 512;
const READ_TIMEOUT_MS = 500;
const WRITE_TIMEOUT_MS = 500;
const SELECTED_VALUES = new Set(['rivet', 'on', 'true', '1']);

type RivetReadCacheEnv = Pick<
  Env,
  'RIVET_READ_CACHE_BACKEND' | 'RIVET_ENDPOINT' | 'RIVET_TOKEN'
>;

export type RivetReadCacheActor = {
  health: () => Promise<{ ok: boolean; schema?: number }>;
  get: (input: { key: string }) => Promise<{ hit: boolean; value?: string }>;
  set: (input: { key: string; value: string; ttl_seconds: number }) => Promise<{ ok: boolean }>;
};

export type RivetReadCacheClient = {
  readCache?: {
    getOrCreate: (key: readonly string[]) => RivetReadCacheActor;
  };
};

export type RivetReadCacheClientFactory = (config: RivetClientConfig) => RivetReadCacheClient;

const defaultClientFactory: RivetReadCacheClientFactory = (config) =>
  createClient(config) as unknown as RivetReadCacheClient;

/** One failed Actor RPC pauses Rivet cache calls and lets Upstash/KV serve traffic. */
let circuitOpenUntil = 0;

export function isRivetReadCacheEnabled(env: RivetReadCacheEnv | undefined): boolean {
  if (!env) return false;
  const selected = String(env.RIVET_READ_CACHE_BACKEND || '').trim().toLowerCase();
  if (!SELECTED_VALUES.has(selected)) return false;
  return rivetConfig(env) !== null;
}

function validKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_KEY_LENGTH) return false;
  for (let index = 0; index < key.length; index++) {
    if (key.charCodeAt(index) <= 0x1f) return false;
  }
  return true;
}

function actorHandle(
  env: RivetReadCacheEnv,
  factory: RivetReadCacheClientFactory,
): RivetReadCacheActor | null {
  const config = rivetConfig(env);
  if (!config) return null;
  try {
    return factory(config).readCache?.getOrCreate(RIVET_READ_CACHE_ACTOR_KEY) ?? null;
  } catch {
    return null;
  }
}

async function bounded<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('RIVET_READ_CACHE_TIMEOUT')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export type RivetReadCacheGetResult =
  | { hit: true; value: string }
  | { hit: false; unavailable: boolean };

export async function getRivetReadCacheValue(
  env: RivetReadCacheEnv | undefined,
  key: string,
  factory: RivetReadCacheClientFactory = defaultClientFactory,
): Promise<RivetReadCacheGetResult> {
  if (!isRivetReadCacheEnabled(env) || !validKey(key)) {
    return { hit: false, unavailable: false };
  }
  if (Date.now() < circuitOpenUntil) return { hit: false, unavailable: true };
  const actor = actorHandle(env!, factory);
  if (!actor) {
    circuitOpenUntil = Date.now() + RIVET_READ_CACHE_FAILURE_COOLDOWN_MS;
    return { hit: false, unavailable: true };
  }
  try {
    const result = await bounded(actor.get({ key }), READ_TIMEOUT_MS);
    if (!result || typeof result !== 'object' || typeof result.hit !== 'boolean') {
      throw new Error('RIVET_READ_CACHE_INVALID_RESPONSE');
    }
    if (!result.hit) {
      circuitOpenUntil = 0;
      return { hit: false, unavailable: false };
    }
    if (typeof result.value !== 'string' || result.value.length > RIVET_READ_CACHE_MAX_BYTES) {
      throw new Error('RIVET_READ_CACHE_INVALID_VALUE');
    }
    circuitOpenUntil = 0;
    return { hit: true, value: result.value };
  } catch {
    circuitOpenUntil = Date.now() + RIVET_READ_CACHE_FAILURE_COOLDOWN_MS;
    return { hit: false, unavailable: true };
  }
}

export async function setRivetReadCacheValue(
  env: RivetReadCacheEnv | undefined,
  key: string,
  value: string,
  ttlSeconds: number,
  factory: RivetReadCacheClientFactory = defaultClientFactory,
): Promise<boolean> {
  if (!isRivetReadCacheEnabled(env) || !validKey(key)) return false;
  if (typeof value !== 'string' || value.length > RIVET_READ_CACHE_MAX_BYTES) return false;
  const ttl = Math.max(1, Math.min(86_400, Math.floor(ttlSeconds || 60)));
  if (Date.now() < circuitOpenUntil) return false;
  const actor = actorHandle(env!, factory);
  if (!actor) {
    circuitOpenUntil = Date.now() + RIVET_READ_CACHE_FAILURE_COOLDOWN_MS;
    return false;
  }
  try {
    const result = await bounded(
      actor.set({ key, value, ttl_seconds: ttl }),
      WRITE_TIMEOUT_MS,
    );
    if (result?.ok !== true) throw new Error('RIVET_READ_CACHE_REJECTED');
    circuitOpenUntil = 0;
    return true;
  } catch {
    circuitOpenUntil = Date.now() + RIVET_READ_CACHE_FAILURE_COOLDOWN_MS;
    return false;
  }
}
