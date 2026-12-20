import { validQrCreateInput, qrTerminalCode, qrStatusEligibility, qrHasReservation, qrOtherDevice, qrCanReview, qrConsumeDeviceMismatch } from '../../services/rivet-actors/auth-qr-contract.js';
/** Optional, isolate-local diagnostics. Never affects authorization or results. */
export type RustShadowEnv = { RUST_SHADOW_ENABLED?: string; RUST_SHADOW_SAMPLE_RATE?: string; RUST_BACKUP_GUARDED_ENABLED?: string };
type ShadowCode = 'MATCH' | 'MISMATCH' | 'CANDIDATE_ERROR';
export type RustShadowSummary = { checks: number; matches: number; mismatches: number; errors: number };
const counts: RustShadowSummary = { checks: 0, matches: 0, mismatches: 0, errors: 0 };

type WasmMap = Record<string, { default?: WebAssembly.Module } | WebAssembly.Module>;
let loaded: WebAssembly.Instance | null = null;
function financeWasm(): WebAssembly.Instance {
  if (loaded) return loaded;
  const modules = import.meta.glob('../wasm/atlas_finance_core.wasm', { eager: true, import: 'default' }) as WasmMap;
  const entry = Object.values(modules)[0];
  const module = entry instanceof WebAssembly.Module ? entry : entry?.default;
  if (!(module instanceof WebAssembly.Module) || WebAssembly.Module.imports(module).length !== 0) throw new Error('unavailable');
  const instance = new WebAssembly.Instance(module, {});
  if (typeof instance.exports.fc_abi_version !== 'function' || instance.exports.fc_abi_version() !== 2 || typeof instance.exports.fc_round_dh !== 'function') throw new Error('incompatible');
  loaded = instance;
  return instance;
}

type Probe = () => boolean;
/** All labels are selected internally, and exceptions and values are discarded. */
function compare(env: RustShadowEnv | undefined, crate: string, check: string, probe: Probe): void {
  try {
    if (env?.RUST_SHADOW_ENABLED !== 'true') return;
    const rate = Number(env.RUST_SHADOW_SAMPLE_RATE);
    if (!Number.isFinite(rate) || rate <= 0 || rate > 1 || Math.random() >= rate) return;
    const started = performance.now();
    let code: ShadowCode = 'CANDIDATE_ERROR';
    try { code = probe() ? 'MATCH' : 'MISMATCH'; } catch { /* No inputs, outputs, or error details. */ }
    counts.checks++;
    if (code === 'MATCH') counts.matches++;
    else if (code === 'MISMATCH') counts.mismatches++;
    else counts.errors++;
    const durationMs = Math.max(0, Math.min(60_000, Math.round(performance.now() - started)));
    try { console.info('[rust-shadow]', { crate, check, match: code === 'CANDIDATE_ERROR' ? null : code === 'MATCH', durationMs, code }); } catch { /* Fail soft. */ }
  } catch { /* Sampling and clock failures must never affect a response. */ }
}

/** Independent whole-dirham reference, no values logged. */
export function shadowDashboardBalance(env: RustShadowEnv | undefined, value: number, candidate?: (n: number) => number): void {
  if (!Number.isFinite(value)) return;
  compare(env, 'atlas-finance-core', 'dashboard_balance_round_dh', () => {
    const wasm = candidate || ((n: number) => (financeWasm().exports.fc_round_dh as (v: number) => number)(n));
    const actual = wasm(value);
    return Number.isFinite(actual) && actual === Math.round(value);
  });
}

// Separate compiled instances: these public, synthetic vectors are never request
// claims, tokens, snapshot rows, stock, replay state, or actual restore inputs.
type Phase3Crate = 'atlas-inventory' | 'atlas-backup' | 'atlas-auth';
type Candidate = () => number;
const phase3Instances: Partial<Record<Phase3Crate, WebAssembly.Instance>> = {};
function phase3Module(crate: Phase3Crate): WebAssembly.Module {
  const maps: Record<Phase3Crate, WasmMap> = {
    'atlas-inventory': import.meta.glob('../wasm/atlas_inventory.wasm', { eager: true, import: 'default' }) as WasmMap,
    'atlas-backup': import.meta.glob('../wasm/atlas_backup.wasm', { eager: true, import: 'default' }) as WasmMap,
    'atlas-auth': import.meta.glob('../wasm/atlas_auth.wasm', { eager: true, import: 'default' }) as WasmMap,
  };
  const entry = Object.values(maps[crate])[0];
  const module = entry instanceof WebAssembly.Module ? entry : entry?.default;
  if (!(module instanceof WebAssembly.Module) || WebAssembly.Module.imports(module).length) throw new Error('unavailable');
  return module;
}
function phase3Wasm(crate: Phase3Crate): WebAssembly.Instance {
  if (phase3Instances[crate]) return phase3Instances[crate]!;
  const instance = new WebAssembly.Instance(phase3Module(crate), {});
  phase3Instances[crate] = instance;
  return instance;
}

/** Fixed expected vector outcomes, implemented independently in TypeScript. */
function reference(crate: Phase3Crate): number {
  if (crate === 'atlas-inventory') {
    const status = (previous: number, revision: number, kind: number, qty: number, observed: number) => {
      if (!Number.isFinite(qty) || (kind === 2 ? qty < 0 : qty <= 0)) return 1;
      if (kind === 1 && previous - qty < -1e-9) return 2;
      if (kind === 2 && observed !== revision) return 3;
      return 0;
    };
    return Number(status(10, 3, 0, 2.5, 0) === 0 && 10 + 2.5 === 12.5)
      | (Number(status(1, 3, 1, 2, 0) === 2) << 1)
      | (Number(status(4, 9, 2, 5, 8) === 3) << 2);
  }
  if (crate === 'atlas-backup') {
    const order = (edges: [string, string][]) => {
      const pending = new Set(['child', 'parent']);
      const result: string[] = [];
      while (pending.size) {
        const next = [...pending].sort().find(name => !edges.some(([child, parent]) => child === name && pending.has(parent)));
        if (!next) return null;
        result.push(next); pending.delete(next);
      }
      return result.join(',');
    };
    const actualDigest = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';
    const validates = (format: string, version: number, digest: string) => format === 'atlas-snapshot' && version === 1 && digest === actualDigest;
    return Number(validates('atlas-snapshot', 1, actualDigest) && order([['child', 'parent']]) === 'parent,child')
      | (Number(order([['child', 'parent'], ['parent', 'child']]) === null) << 1)
      | (Number(!validates('atlas-snapshot', 1, '0'.repeat(64))) << 2);
  }
  const claims = (now: number) => now >= 10 && now < 100;
  const dpop = (seen: boolean) => !seen && 'POST'.toUpperCase() === 'POST' && Math.abs(100 - 100) <= 60;
  const transition = (state: string, action: string) => state === 'approved' && action === 'consume' ? 'consumed' : state === 'pending' && action === 'approve' ? 'approved' : null;
  return Number(claims(99)) | (Number(!claims(100)) << 1) | (Number(dpop(false)) << 2)
    | (Number(!dpop(true)) << 3) | (Number(transition('approved', 'consume') === 'consumed') << 4)
    | (Number(transition('consumed', 'approve') === null) << 5);
}

function wasmProbe(crate: Phase3Crate): number {
  const e = phase3Wasm(crate).exports;
  if (crate === 'atlas-inventory') {
    if (typeof e.inventory_abi_version !== 'function' || e.inventory_abi_version() !== 1 || typeof e.inventory_status !== 'function' || typeof e.inventory_quantity !== 'function') throw new Error('incompatible');
    return Number(e.inventory_status(10, 3, 0, 0, 2.5, 0) === 0 && e.inventory_quantity(10, 3, 0, 0, 2.5, 0) === 12.5)
      | (Number(e.inventory_status(1, 3, 0, 1, 2, 0) === 2) << 1)
      | (Number(e.inventory_status(4, 9, 0, 2, 5, 8) === 3) << 2);
  }
  const fn = crate === 'atlas-backup' ? e.backup_shadow_probe_v1 : e.auth_shadow_probe_v1;
  if (typeof fn !== 'function') throw new Error('incompatible');
  return Number(fn());
}

/** The v1 inventory ABI represents revisions as u32. Larger revisions are
 * deliberately not sampled: truncation would create a false comparison. */
type InventoryInput = { previous: number; revision: number; allowNegative: boolean; kind: 0 | 1 | 2; quantity: number; observed: number };
type InventoryOutcome = { status: 0 | 1 | 2 | 3; delta?: number; quantity?: number };
type InventoryCandidate = (input: InventoryInput) => InventoryOutcome;
function inventoryCandidate(input: InventoryInput): InventoryOutcome {
  const e = phase3Wasm('atlas-inventory').exports;
  if (typeof e.inventory_abi_version !== 'function' || e.inventory_abi_version() !== 1 || typeof e.inventory_status !== 'function' || typeof e.inventory_delta !== 'function' || typeof e.inventory_quantity !== 'function') throw new Error('incompatible');
  const args = [input.previous, input.revision, Number(input.allowNegative), input.kind, input.quantity, input.observed];
  const status = Number(e.inventory_status(...args));
  if (!Number.isInteger(status) || status < 0 || status > 3) throw new Error('incompatible');
  if (status !== 0) return { status: status as 1 | 2 | 3 };
  return { status: 0, delta: Number(e.inventory_delta(...args)), quantity: Number(e.inventory_quantity(...args)) };
}

/** Compare an already-computed TypeScript stock calculation, never the CAS or
 * persisted result. No inputs, values, identifiers, or exception text logged. */
export function shadowInventoryMovement(env: RustShadowEnv | undefined, input: InventoryInput, expected: InventoryOutcome, candidate: InventoryCandidate = inventoryCandidate): void {
  try {
    if (!Number.isSafeInteger(input.revision) || input.revision < 0 || input.revision > 0xffffffff || !Number.isSafeInteger(input.observed) || input.observed < 0 || input.observed > 0xffffffff || !Number.isFinite(input.previous)) return;
    compare(env, 'atlas-inventory', 'live_movement_v1', () => {
      const actual = candidate(input);
      return actual.status === expected.status && (expected.status !== 0 || (actual.delta === expected.delta && actual.quantity === expected.quantity));
    });
  } catch { /* Diagnostics cannot affect stock mutation or response. */ }
}

/** Numeric subsets only; no tokens, identities, headers or proof strings enter WASM. */
export function shadowAuthTime(env: RustShadowEnv | undefined, check: 'dpop_time' | 'session_expiry', now: number, value: number, candidate?: (now: number, value: number) => number): void {
  try {
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(value)) return;
    compare(env, 'atlas-auth', check, () => {
      const exports = candidate ? null : phase3Wasm('atlas-auth').exports;
      const fn = candidate || (check === 'dpop_time' ? exports?.auth_dpop_time_shadow_v1 : exports?.auth_expiry_shadow_v1);
      if (typeof fn !== 'function') throw new Error('unavailable');
      const result = Number(fn(now, value));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === (check === 'dpop_time' ? Math.abs(now - value) <= 60 : now < value);
    });
  } catch { /* Never change an authentication decision. */ }
}

/** Compare the already-computed digest words only; never log hashes or data. */
export function shadowBackupDigest(env: RustShadowEnv | undefined, actual: string, claimed: string, candidate?: (...words: number[]) => number): void {
  try {
    if (!/^[a-f0-9]{64}$/.test(actual) || !/^[a-f0-9]{64}$/.test(claimed)) return;
    compare(env, 'atlas-backup', 'snapshot_digest_equality', () => {
      const fn = candidate || phase3Wasm('atlas-backup').exports.backup_digest_equal_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const words = [actual, claimed].flatMap(hash => Array.from({ length: 8 }, (_, i) => parseInt(hash.slice(i * 8, i * 8 + 8), 16)));
      const result = Number(fn(...words));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === (actual === claimed);
    });
  } catch { /* Never alter backup evidence or restore operations. */ }
}

/** Fresh instance per call. No snapshot or digest is logged, and all linear
 * memory is wiped even if the candidate fails. */
function rawBackupDigestCandidate(raw: string, claimed: string): number {
  if (raw.length > 1_000_000 || claimed.length !== 64) throw new Error('unsupported');
  const instance = new WebAssembly.Instance(phase3Module('atlas-backup'), {});
  const e = instance.exports, memory = e.memory, alloc = e.backup_scrub_alloc_v1;
  const free = e.backup_scrub_free_v1, verify = e.backup_canonical_digest_verify_v1;
  if (!(memory instanceof WebAssembly.Memory) || typeof alloc !== 'function' || typeof free !== 'function' || typeof verify !== 'function') throw new Error('unavailable');
  let ptr = 0, hashPtr = 0;
  try {
    ptr = Number(alloc(raw.length)); hashPtr = Number(alloc(claimed.length));
    if (!ptr || !hashPtr) throw new Error('unavailable');
    const input = new Uint16Array(memory.buffer, ptr, raw.length), digest = new Uint16Array(memory.buffer, hashPtr, claimed.length);
    for (let i = 0; i < raw.length; i++) input[i] = raw.charCodeAt(i);
    for (let i = 0; i < claimed.length; i++) digest[i] = claimed.charCodeAt(i);
    return Number(verify(ptr, raw.length, hashPtr, claimed.length));
  } finally {
    try { if (ptr) free(ptr, raw.length); if (hashPtr) free(hashPtr, claimed.length); } catch { /* Wipe below. */ }
    new Uint8Array(memory.buffer).fill(0);
  }
}

/** Raw snapshot comparison, sampled and fail-soft. Worker remains authoritative. */
export function shadowRawBackupDigest(env: RustShadowEnv | undefined, raw: string, claimed: string, expected: boolean): void {
  try {
    compare(env, 'atlas-backup', 'raw_snapshot_digest_v1', () => {
      const result = rawBackupDigestCandidate(raw, claimed);
      if (result !== 0 && result !== 1) throw new Error('unsupported');
      return Boolean(result) === expected;
    });
  } catch { /* Diagnostics do not change restore behavior. */ }
}

/** Default-on safety-snapshot guard. The Worker has already computed the full
 * WebCrypto reference; use Rust only on exact agreement. Unsupported inputs,
 * mismatches, allocation/load errors and logging errors all return the Worker
 * result. This does not implement FK ordering or legacy evidence acceptance. */
export function guardedBackupDigest(
  env: RustShadowEnv | undefined, raw: string, claimed: string, workerResult: boolean,
  candidate: (raw: string, claimed: string) => number = rawBackupDigestCandidate,
): boolean {
  let code: 'MATCH' | 'MISMATCH' | 'FALLBACK';
  try {
    if (env?.RUST_BACKUP_GUARDED_ENABLED === 'false' || env?.RUST_BACKUP_GUARDED_ENABLED === '0') return workerResult;
    const result = candidate(raw, claimed);
    if (result !== 0 && result !== 1) code = 'FALLBACK';
    else if (Boolean(result) !== workerResult) code = 'MISMATCH';
    else {
      try { console.info('[rust-guard]', { check: 'backup_snapshot_digest_v1', code: 'MATCH' }); } catch { /* Fail soft. */ }
      return Boolean(result);
    }
  } catch { code = 'FALLBACK'; }
  try { console.info('[rust-guard]', { check: 'backup_snapshot_digest_v1', code }); } catch { /* Fail soft. */ }
  return workerResult;
}

/** Shadow the managed restore's preferred-order algorithm only. Table names
 * remain in TypeScript; WASM receives numeric ranks and snapshot indices. This
 * does not validate the selection, FK graph, row data, or restore safety. */
export function shadowBackupRestoreOrder(env: RustShadowEnv | undefined, selected: readonly string[], preferred: readonly string[], ordered: readonly string[], candidate?: (a: number, ai: number, b: number, bi: number) => number): void {
  try {
    compare(env, 'atlas-backup', 'restore_preferred_order', () => {
      if (selected.length > 10000 || preferred.length >= 0xffffffff) throw new Error('unsupported');
      const fn = candidate || phase3Wasm('atlas-backup').exports.backup_restore_order_before_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const keys = selected.map((name, index) => {
        const rank = preferred.indexOf(name);
        return { index, rank: rank < 0 ? 0xffffffff : rank };
      });
      keys.sort((a, b) => {
        const ab = Number(fn(a.rank, a.index, b.rank, b.index));
        const ba = Number(fn(b.rank, b.index, a.rank, a.index));
        if ((ab !== 0 && ab !== 1) || (ba !== 0 && ba !== 1) || (ab && ba)) throw new Error('incompatible');
        return ba - ab;
      });
      return ordered.length === keys.length && keys.every((key, index) => selected[key.index] === ordered[index]);
    });
  } catch { /* Diagnostics must not affect a restore. */ }
}

/** Initial restore compatibility predicate only, not full validation. */
export function shadowBackupCompatibility(env: RustShadowEnv | undefined, payload: any, expected: boolean, candidate?: (app: number, version: number, exported: number, tables: number) => number): void {
  try {
    compare(env, 'atlas-backup', 'restore_compatibility', () => {
      const fn = candidate || phase3Wasm('atlas-backup').exports.backup_compatibility_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const result = Number(fn(Number(payload.app === 'atlas-commerce'), Number(payload.version === 1 || payload.version === 2), Number(Boolean(payload.exported_at)), Number(typeof payload.tables === 'object')));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === expected;
    });
  } catch { /* Never change restore decisions. */ }
}

/** Shadow only v3 session lifetime policy, never identity, credential or replay. */
export function shadowSessionPolicy(env: RustShadowEnv | undefined, now: number, cap: number, absolute: number, issued: unknown, expected: boolean, candidate?: (now: number, cap: number, absolute: number, issued: number, present: number) => number): void {
  try {
    compare(env, 'atlas-auth', 'session_lifetime_policy', () => {
      const fn = candidate || phase3Wasm('atlas-auth').exports.auth_session_policy_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const number = issued === null || issued === undefined ? NaN : Number(issued);
      const present = Number(Number.isFinite(number));
      const result = Number(fn(now, cap, absolute, present ? number : 0, present));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === expected;
    });
  } catch { /* Never change authentication decisions. */ }
}

type JtiCandidate = { char: (code: number) => number; finish: (length: number, last: number, invalid: number) => number };
/** Check JTI syntax independently of signatures and replay storage. */
export function shadowDpopJti(env: RustShadowEnv | undefined, jti: unknown, expected: boolean, candidate?: JtiCandidate): void {
  try {
    compare(env, 'atlas-auth', 'dpop_jti_shape', () => {
      const e = candidate ? null : phase3Wasm('atlas-auth').exports;
      const char = candidate?.char || e?.auth_base64url_value_shadow_v1;
      const finish = candidate?.finish || e?.auth_jti_shape_shadow_v1;
      if (typeof char !== 'function' || typeof finish !== 'function') throw new Error('unavailable');
      if (typeof jti !== 'string') return !expected;
      let last = 255, invalid = 0;
      for (let i = 0; i < jti.length; i++) {
        last = Number(char(jti.charCodeAt(i)));
        if (!Number.isInteger(last) || (last !== 255 && (last < 0 || last > 63))) throw new Error('incompatible');
        if (last === 255) invalid = 1;
      }
      const result = Number(finish(jti.length, last, invalid));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === expected;
    });
  } catch { /* Never affect proof validation. */ }
}

type RowCandidate = { char: (code: number, first: number) => number; value: (kind: number, n: number) => number; shape: (object: number, keys: number, keyValid: number, valuesValid: number) => number };
/** Shadow managed atomic preflight row validation using the live schema. Never
 * logs names or values; no row data or strings enter WASM memory. */
export function shadowRestoreRow(env: RustShadowEnv | undefined, row: unknown, cols: ReadonlySet<string>, expected: boolean, candidate?: RowCandidate): void {
  try {
    compare(env, 'atlas-backup', 'restore_row_shape', () => {
      const e = candidate ? null : phase3Wasm('atlas-backup').exports;
      const char = candidate?.char || e?.backup_row_ident_char_shadow_v1;
      const value = candidate?.value || e?.backup_row_value_shadow_v1;
      const shape = candidate?.shape || e?.backup_row_shape_shadow_v1;
      if (typeof char !== 'function' || typeof value !== 'function' || typeof shape !== 'function') throw new Error('unavailable');
      const obj = !!row && typeof row === 'object' && !Array.isArray(row);
      const keys = obj ? Object.keys(row) : [];
      let keyValid = true, valuesValid = true;
      for (const key of keys) {
        if (!key.length || !cols.has(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) keyValid = false;
        for (let i = 0; i < key.length; i++) {
          const result = Number(char(key.charCodeAt(i), Number(i === 0)));
          if (result !== 0 && result !== 1) throw new Error('incompatible');
          if (!result) keyValid = false;
        }
        const v = (row as Record<string, unknown>)[key];
        const kind = v === null ? 0 : typeof v === 'string' ? 1 : typeof v === 'number' ? 2 : 3;
        const result = Number(value(kind, kind === 2 ? v as number : 0));
        if (result !== 0 && result !== 1) throw new Error('incompatible');
        if (!result) valuesValid = false;
      }
      const result = Number(shape(Number(obj), keys.length, Number(keyValid), Number(valuesValid)));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === expected;
    });
  } catch { /* Never affect a restore decision. */ }
}

type SelectionCandidate = { char: (code: number, first: number) => number; check: (...flags: number[]) => number };
/** Compare managed selection validation and its fixed error precedence only.
 * Table names and job identifiers remain in TypeScript and are never logged. */
export function shadowRestoreSelection(env: RustShadowEnv | undefined, job: string, order: string[], tables: Record<string, unknown>, allowed: ReadonlySet<string>, security: ReadonlySet<string>, group: readonly string[], history: readonly string[], error: unknown, candidate?: SelectionCandidate): void {
  try {
    compare(env, 'atlas-backup', 'restore_selection', () => {
      const e = candidate ? null : phase3Wasm('atlas-backup').exports;
      const char = candidate?.char || e?.backup_row_ident_char_shadow_v1;
      const check = candidate?.check || e?.backup_selection_shadow_v1;
      if (typeof char !== 'function' || typeof check !== 'function') throw new Error('unavailable');
      if (order.length > 10000) throw new Error('unsupported');
      let identifiers = true;
      for (const name of order) {
        if (typeof name !== 'string' || name.length > 4096) throw new Error('unsupported');
        if (!name.length) { identifiers = false; continue; }
        for (let i = 0; i < name.length; i++) {
          const valid = Number(char(name.charCodeAt(i), Number(i === 0)));
          if (valid !== 0 && valid !== 1) throw new Error('incompatible');
          if (!valid) identifiers = false;
        }
      }
      const flags = [Boolean(job), order.length > 0, new Set(order).size === order.length, identifiers,
        order.every(t => allowed.has(t)), order.every(t => Array.isArray(tables[t])), order.some(t => security.has(t)),
        group.some(t => order.includes(t)), group.every(t => order.includes(t)),
        history.some(t => Array.isArray(tables[t]) && (tables[t] as unknown[]).length > 0)].map(Number);
      const actual = Number(check(...flags));
      if (!Number.isInteger(actual) || actual < 0 || actual > 4) throw new Error('incompatible');
      const codes = ['RESTORE_INVALID_TABLE', 'RESTORE_TABLE_MISSING', 'RESTORE_SECURITY_TABLE_BLOCKED', 'RESTORE_RECEIPT_GROUP_INCOMPLETE'];
      const expected = error === null ? 0 : error instanceof Error ? codes.indexOf(error.message) + 1 : -1;
      if (error !== null && expected <= 0) throw new Error('unknown');
      return actual === expected;
    });
  } catch { /* No influence on validation or transactions. */ }
}

/** QR exchange read-side branch only; does not predict actor CAS or writes. */
export function shadowQrExchangeBranch(env: RustShadowEnv | undefined, qr: { status: unknown; expires_at: number; exchange_reserved?: unknown }, now: number, expected: number, candidate?: (status: number, expired: number, reserved: number) => number): void {
  try {
    compare(env, 'atlas-auth', 'qr_exchange_branch', () => {
      const fn = candidate || phase3Wasm('atlas-auth').exports.auth_qr_exchange_branch_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const status = ['consumed', 'denied', 'expired', 'approved', 'claimed'].indexOf(qr.status as string) + 1;
      const result = Number(fn(status, Number(qr.expires_at <= now), Number(qr.exchange_reserved === true)));
      if (!Number.isInteger(result) || result < 1 || result > 6) throw new Error('incompatible');
      return result === expected;
    });
  } catch { /* Never affect QR or nonce consumption. */ }
}

type DpopFieldCandidate = { equal: (a: number, b: number) => number; method: (code: number) => number; check: (...flags: number[]) => number };
/** DPoP string equality and uppercase-method shape; URL normalization and
 * access-token SHA-256 remain authoritative host computations. */
export function shadowDpopField(env: RustShadowEnv | undefined, kind: 0 | 1 | 2 | 3 | 4, actual: unknown, actualPresent: boolean, expected: unknown, expectedPresent: boolean, hostValid: boolean, authoritative: boolean, candidate?: DpopFieldCandidate): void {
  try {
    compare(env, 'atlas-auth', kind === 0 ? 'dpop_method' : kind === 1 ? 'dpop_target' : kind === 2 ? 'dpop_ath' : kind === 3 ? 'dpop_transaction' : 'dpop_nonce', () => {
      const e = candidate ? null : phase3Wasm('atlas-auth').exports;
      const equal = candidate?.equal || e?.auth_dpop_unit_equal_shadow_v1;
      const method = candidate?.method || e?.auth_dpop_method_unit_shadow_v1;
      const check = candidate?.check || e?.auth_dpop_field_shadow_v1;
      if (typeof equal !== 'function' || typeof method !== 'function' || typeof check !== 'function') throw new Error('unavailable');
      const strings = typeof actual === 'string' && typeof expected === 'string';
      const a = typeof actual === 'string' ? actual : '', b = typeof expected === 'string' ? expected : '';
      if (a.length > 8192 || b.length > 8192) throw new Error('unsupported');
      let eq = true, methodValid = b.length > 0;
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        const v = Number(equal(a.charCodeAt(i), b.charCodeAt(i)));
        if (v !== 0 && v !== 1) throw new Error('incompatible');
        if (!v) eq = false;
      }
      if (kind === 0) for (let i = 0; i < b.length; i++) {
        const v = Number(method(b.charCodeAt(i)));
        if (v !== 0 && v !== 1) throw new Error('incompatible');
        if (!v) methodValid = false;
      }
      const result = Number(check(kind, Number(expectedPresent), Number(actualPresent), Number(strings), Number(a.length === b.length), Number(eq), Number(hostValid), Number(methodValid)));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === authoritative;
    });
  } catch { /* Never change proof validation. */ }
}

/** Compare the strict row-origin/username/role and revoked bindings only. */
export function shadowSessionBindings(env: RustShadowEnv | undefined, row: { revoked: unknown; origin: unknown; username: unknown; role: unknown }, origin: unknown, username: unknown, role: unknown, candidate?: (active: number, origin: number, username: number, role: number) => number): void {
  try {
    compare(env, 'atlas-auth', 'session_row_bindings', () => {
      const fn = candidate || phase3Wasm('atlas-auth').exports.auth_session_bindings_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const active = row.revoked === 0, sameOrigin = row.origin === origin, sameUsername = row.username === username, sameRole = row.role === role;
      const result = Number(fn(Number(active), Number(sameOrigin), Number(sameUsername), Number(sameRole)));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === (active && sameOrigin && sameUsername && sameRole);
    });
  } catch { /* Never affect session validation. */ }
}

/** Numeric size policy only; serialization remains in the host and is
 * performed only if sampled, with all errors discarded. */
export function shadowRestoreSize(env: RustShadowEnv | undefined, order: string[], tables: Record<string, unknown>, maxRows: number, maxBytes: number, expected: boolean, candidate?: (rows: number, bytes: number, maxRows: number, maxBytes: number) => number): void {
  try {
    compare(env, 'atlas-backup', 'restore_size', () => {
      const fn = candidate || phase3Wasm('atlas-backup').exports.backup_size_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const rows = order.reduce((n, t) => n + (Array.isArray(tables[t]) ? (tables[t] as unknown[]).length : 0), 0);
      const bytes = new TextEncoder().encode(JSON.stringify({ order, tables })).length;
      const result = Number(fn(rows, bytes, maxRows, maxBytes));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === expected;
    });
  } catch { /* Diagnostics must not change restore results. */ }
}

/** Request-shape branch only; Turnstile, status transitions and D1 remain authoritative. */
export function shadowChallengeRequest(env: RustShadowEnv | undefined, decision: unknown, presentation: unknown, confirmed: unknown, token: unknown, expected: boolean, candidate?: (decision: number, browser: number, confirmed: number, string: number, length: number) => number): void {
  try {
    compare(env, 'atlas-auth', 'challenge_request', () => {
      const fn = candidate || phase3Wasm('atlas-auth').exports.auth_challenge_request_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const result = Number(fn(decision === 'deny' ? 1 : decision === 'approve' ? 2 : 0, Number(presentation === 'system_browser'), Number(confirmed === true), Number(typeof token === 'string'), typeof token === 'string' ? token.length : 0));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === expected;
    });
  } catch { /* Never alter a challenge decision. */ }
}

/** Evidence structure after digest verification, before accepting pre-image. */
export function shadowBackupEvidenceShape(env: RustShadowEnv | undefined, captured: string[], schema: Record<string, unknown>, tables: Record<string, unknown>, typedNames: string[], typed: unknown, candidate?: (...values: number[]) => number): void {
  try {
    compare(env, 'atlas-backup', 'evidence_structure', () => {
      const fn = candidate || phase3Wasm('atlas-backup').exports.backup_evidence_shape_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const schemaOk = captured.every(name => typeof schema[name] === 'string' && !!schema[name]);
      const object = !!typed && typeof typed === 'object' && !Array.isArray(typed);
      const t = object ? typed as Record<string, any> : {};
      const entriesOk = typedNames.every(name => Array.isArray(t[name]?.columns) && Array.isArray(t[name]?.rows) && Array.isArray(tables[name]) && t[name].rows.length === (tables[name] as unknown[]).length);
      const schemaCount = Object.keys(schema).length;
      const expected = captured.length === schemaCount && schemaOk && object && Object.keys(t).length === typedNames.length && entriesOk;
      const result = Number(fn(captured.length, schemaCount, Number(schemaOk), Number(object), Object.keys(t).length, typedNames.length, Number(entriesOk)));
      if (!Number.isInteger(result) || result < 0 || result > 2) throw new Error('incompatible');
      return (result === 0) === expected;
    });
  } catch { /* Never influence evidence acceptance. */ }
}

/** Header/JWK structural subset; string values never enter diagnostics logs. */
export function shadowDpopHeader(env: RustShadowEnv | undefined, header: Record<string, any>, candidate?: (...values: number[]) => number): void {
  try {
    compare(env, 'atlas-auth', 'dpop_header_shape', () => {
      const fn = candidate || phase3Wasm('atlas-auth').exports.auth_dpop_header_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const headerKeys = ['typ', 'alg', 'jwk'];
      const keyKeys = ['kty', 'crv', 'x', 'y'];
      const jwk = header.jwk;
      const isObject = !!jwk && typeof jwk === 'object' && !Array.isArray(jwk);
      const mask = (obj: Record<string, unknown>, keys: string[]) => keys.reduce((v, k, i) => v | (Number(Object.hasOwn(obj, k)) << i), 0);
      const unknown = (obj: Record<string, unknown>, keys: string[]) => Object.keys(obj).some(k => !keys.includes(k));
      const hm = mask(header, headerKeys), he = unknown(header, headerKeys);
      const km = isObject ? mask(jwk, keyKeys) : 0, ke = isObject && unknown(jwk, keyKeys);
      const type = header.typ === 'dpop+jwt', alg = header.alg === 'ES256', kty = isObject && jwk.kty === 'EC', crv = isObject && jwk.crv === 'P-256';
      const expected = hm === 7 && !he && type && alg && isObject && km === 15 && !ke && kty && crv;
      const result = Number(fn(hm, Number(he), Number(type), Number(alg), Number(isObject), km, Number(ke), Number(kty), Number(crv)));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === expected;
    });
  } catch { /* Never influence proof validation. */ }
}

/** Staged restore string encoding and per-row/run limits; no strings logged. */
export function shadowStagedSurrogates(env: RustShadowEnv | undefined, values: readonly (string | number | null)[], expected: boolean, candidate?: (unit: number) => number): void {
  try {
    compare(env, 'atlas-backup', 'stage_surrogates', () => {
      const fn = candidate || phase3Wasm('atlas-backup').exports.backup_surrogate_unit_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      let valid = true;
      for (const value of values) if (typeof value === 'string') {
        let high = false;
        for (let i = 0; i < value.length; i++) {
          const kind = Number(fn(value.charCodeAt(i)));
          if (kind !== 0 && kind !== 1 && kind !== 2) throw new Error('incompatible');
          if (high && kind !== 2) valid = false;
          if (!high && kind === 2) valid = false;
          high = kind === 1;
        }
        if (high) valid = false;
      }
      return valid === expected;
    });
  } catch { /* Ignore candidate failures. */ }
}
export function shadowStagedLimit(env: RustShadowEnv | undefined, value: number, limit: number, expected: boolean, candidate?: (value: number, limit: number) => number): void {
  try {
    compare(env, 'atlas-backup', 'stage_limit', () => {
      const fn = candidate || phase3Wasm('atlas-backup').exports.backup_stage_limit_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const result = Number(fn(value, limit));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === expected;
    });
  } catch { /* Ignore candidate failures. */ }
}

/** Compare the actor's pure create input predicate, not its transactional result. */
export function shadowQrCreateInput(env: RustShadowEnv | undefined, input: any, now: number, candidate?: (...flags: number[]) => number): void {
  try {
    compare(env, 'atlas-auth', 'qr_create_input', () => {
      const fn = candidate || phase3Wasm('atlas-auth').exports.auth_qr_create_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const text = (v: unknown, max: number, empty = false) => typeof v === 'string' && v.length <= max && (empty || v.length > 0);
      const request = input?.request_id == null ? null : input.request_id;
      const expires = Number(input?.expires_at);
      const creator = input?.created_by;
      const flags = [typeof input?.token === 'string' && /^(?:[a-f0-9]{48}|[a-f0-9]{64})$/.test(input.token), text(input?.username, 64, true), text(input?.role, 32, true), text(creator, 128), request === null || text(request, 128), Number.isSafeInteger(expires) && expires > now && expires <= now + 900000];
      const result = Number(fn(...flags.map(Number), creator === 'pc-login' ? 1 : creator === 'desktop-v3' ? 2 : 0, Number(!!input?.username), Number(!!input?.role), Number(!!request)));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === validQrCreateInput(input, now);
    });
  } catch { /* Diagnostics never affect actor calls. */ }
}
/** Missing-at-capture sentinel only; table names/contents are never logged. */
export function shadowAbsentTableSentinel(env: RustShadowEnv | undefined, value: unknown, expected: boolean, candidate?: (object: number, keys: number, marker: number) => number): void {
  try {
    compare(env, 'atlas-backup', 'absent_table_sentinel', () => {
      const fn = candidate || phase3Wasm('atlas-backup').exports.backup_absent_sentinel_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const object = !!value && typeof value === 'object';
      const keys = object ? Object.keys(value).length : 0;
      const marker = object && (value as any).error === 'table_missing_or_skip';
      const result = Number(fn(Number(object), keys, Number(marker)));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === expected;
    });
  } catch { /* Diagnostics never affect restore. */ }
}

/** Actor terminal status mapping only, not a predicted transition. */
export function shadowQrTerminal(env: RustShadowEnv | undefined, status: unknown, candidate?: (status: number) => number): void {
  try {
    compare(env, 'atlas-auth', 'qr_terminal_code', () => {
      const fn = candidate || phase3Wasm('atlas-auth').exports.auth_qr_terminal_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const code = status === 'expired' ? 1 : status === 'denied' ? 2 : status === 'consumed' ? 3 : 0;
      const result = Number(fn(code));
      if (!Number.isInteger(result) || result < 0 || result > 3) throw new Error('incompatible');
      const expected = qrTerminalCode(status);
      return result === (expected === 'EXPIRED' ? 1 : expected === 'DENIED' ? 2 : expected === 'USED' ? 3 : 0);
    });
  } catch { /* No influence on actor or auth decisions. */ }
}

/** Compare the managed per-table filtering and partial preservation branch. */
export function shadowRestoreTableFilter(env: RustShadowEnv | undefined, tables: Record<string, unknown>, allowed: ReadonlySet<string>, partial: boolean, security: ReadonlySet<string>, scrub: ReadonlySet<string>, selected: readonly string[], preserved: readonly string[], candidate?: (allowed: number, identifier: number, array: number, partial: number, sensitive: number) => number): void {
  try {
    compare(env, 'atlas-backup', 'restore_table_filter', () => {
      const fn = candidate || phase3Wasm('atlas-backup').exports.backup_table_filter_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const keys = Object.keys(tables || {});
      if (keys.length > 10000) throw new Error('unsupported');
      const actualSelected: string[] = [], actualPreserved: string[] = [];
      for (const name of keys) {
        const result = Number(fn(Number(allowed.has(name)), Number(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)), Number(Array.isArray(tables[name])), Number(partial), Number(security.has(name) || scrub.has(name))));
        if (!Number.isInteger(result) || result < 0 || result > 2) throw new Error('incompatible');
        if (result === 1) actualSelected.push(name);
        if (result === 2) actualPreserved.push(name);
      }
      return actualSelected.length === selected.length && actualSelected.every((n, i) => n === selected[i]) && actualPreserved.length === preserved.length && actualPreserved.every((n, i) => n === preserved[i]);
    });
  } catch { /* Never affect selection. */ }
}

/** Compare status-only actor guards, never concurrent outcomes. */
export function shadowQrStatusEligibility(env: RustShadowEnv | undefined, status: unknown, candidate?: (action: number, status: number) => number): void {
  try {
    compare(env, 'atlas-auth', 'qr_status_eligibility', () => {
      const fn = candidate || phase3Wasm('atlas-auth').exports.auth_qr_status_eligibility_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const statusCode = status === 'pending' ? 1 : status === 'claimed' ? 2 : status === 'approved' ? 3 : 0;
      return (['claim', 'bind', 'approve', 'consume'] as const).every((action, i) => {
        const result = Number(fn(i < 2 ? 0 : i - 1, statusCode));
        if (!Number.isInteger(result) || result < 0 || result > 3) throw new Error('incompatible');
        const expected = qrStatusEligibility(action, status);
        return result === (expected === 'USED' ? 1 : expected === 'NOT_CLAIMED' ? 2 : expected === 'WAIT' ? 3 : 0);
      });
    });
  } catch { /* Never affect actor decisions. */ }
}
/** Compare ABK envelope prefix only; no bytes or contents are logged. */
export function shadowBackupEnvelope(env: RustShadowEnv | undefined, header: Uint8Array, expected: boolean, candidate?: (length: number, a: number, b: number, k: number, version: number) => number): void {
  try {
    compare(env, 'atlas-backup', 'backup_envelope', () => {
      const fn = candidate || phase3Wasm('atlas-backup').exports.backup_envelope_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const result = Number(fn(header.length, header[0] ?? 256, header[1] ?? 256, header[2] ?? 256, header[3] ?? 256));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === expected;
    });
  } catch { /* Never affect backup validation. */ }
}

/** Required/optional DPoP payload keys; no claims or values are logged. */
export function shadowDpopClaimKeys(env: RustShadowEnv | undefined, claims: Record<string, unknown>, candidate?: (required: number, unknown: number) => number): void {
  try {
    compare(env, 'atlas-auth', 'dpop_claim_keys', () => {
      const fn = candidate || phase3Wasm('atlas-auth').exports.auth_dpop_claim_keys_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const required = ['jti', 'htm', 'htu', 'iat', 'nonce'];
      const allowed = new Set([...required, 'ath', 'atlas_txn']);
      const mask = required.reduce((m, k, i) => m | (Number(Object.hasOwn(claims, k)) << i), 0);
      const unknown = Object.keys(claims).some(k => !allowed.has(k));
      const result = Number(fn(mask, Number(unknown)));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === (required.every(k => Object.hasOwn(claims, k)) && !unknown);
    });
  } catch { /* No impact on proof validation. */ }
}

/** Pure actor predicates; no state changes, identifiers or fingerprints logged. */
export function shadowQrPredicates(env: RustShadowEnv | undefined, input: { reserved: unknown; expiry: unknown; now: number; status: unknown; stored: unknown; incoming: unknown; creator: unknown; username: unknown; role: unknown }, candidate?: { reservation: (p: number, expiry: number, now: number) => number; device: (kind: number, relevant: number, stored: number, equal: number) => number; review: (same: number, owner: number, admin: number) => number }): void {
  try {
    compare(env, 'atlas-auth', 'qr_pure_predicates', () => {
      const e = candidate ? null : phase3Wasm('atlas-auth').exports;
      const reservation = candidate?.reservation || e?.auth_qr_reservation_shadow_v1;
      const device = candidate?.device || e?.auth_qr_device_shadow_v1;
      const review = candidate?.review || e?.auth_qr_review_shadow_v1;
      if (typeof reservation !== 'function' || typeof device !== 'function' || typeof review !== 'function') throw new Error('unavailable');
      const valid = (v: unknown) => { const n = Number(v); if (n !== 0 && n !== 1) throw new Error('incompatible'); return !!n; };
      const has = input.reserved !== null && input.reserved !== undefined;
      const expiry = Number(input.expiry);
      const hasStored = !!input.stored, same = input.stored === input.incoming;
      return valid(reservation(Number(has), expiry, input.now)) === qrHasReservation(input.reserved, input.expiry, input.now)
        && valid(device(0, Number(input.status === 'claimed'), Number(hasStored), Number(same))) === qrOtherDevice(input.status, input.stored, input.incoming)
        && valid(device(1, Number(input.creator !== 'pc-login'), Number(hasStored), Number(same))) === qrConsumeDeviceMismatch(input.creator, input.stored, input.incoming)
        && valid(review(Number(input.creator === input.username), Number(input.role === 'owner'), Number(input.role === 'admin'))) === qrCanReview(input.creator, input.username, input.role);
    });
  } catch { /* Never affect actor decisions. */ }
}

/** Host-normalized scrub decision only; no usernames, keys or rows are logged. */
export function shadowScrubAction(env: RustShadowEnv | undefined, kind: 0 | 1 | 2, userMatch: boolean, entityMatch: boolean, expected: number, candidate?: (kind: number, user: number, entity: number) => number): void {
  try {
    compare(env, 'atlas-backup', 'scrub_action', () => {
      const fn = candidate || phase3Wasm('atlas-backup').exports.backup_scrub_action_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const result = Number(fn(kind, Number(userMatch), Number(entityMatch)));
      if (!Number.isInteger(result) || result < 0 || result > 2) throw new Error('incompatible');
      return result === expected;
    });
  } catch { /* No effect on account scrubbing. */ }
}
/** Compare depth/node bounds only; not a JSON parser or syntax validation. */
export function shadowStrictJsonBudget(env: RustShadowEnv | undefined, depth: number, nodes: number, expected: boolean, candidate?: (depth: number, nodes: number) => number): void {
  try {
    compare(env, 'atlas-auth', 'dpop_json_budget', () => {
      const fn = candidate || phase3Wasm('atlas-auth').exports.auth_json_budget_shadow_v1;
      if (typeof fn !== 'function') throw new Error('unavailable');
      const result = Number(fn(depth, nodes));
      if (result !== 0 && result !== 1) throw new Error('incompatible');
      return Boolean(result) === expected;
    });
  } catch { /* Never affect proof parsing. */ }
}

/** Full raw UTF-16 proof JSON syntax shadow. Input is copied only when sampled;
 * the temporary WASM allocation is wiped in finally and is never logged. */
export function shadowStrictProofJson(env: RustShadowEnv | undefined, input: string, expected: boolean, candidate?: (text: string) => boolean): void {
  try {
    if (input.length > 8192) return;
    compare(env, 'atlas-auth', 'dpop_strict_json', () => {
      if (candidate) return candidate(input) === expected;
      const e = phase3Wasm('atlas-auth').exports;
      const memory = e.memory;
      const alloc = e.auth_json_alloc_v1, validate = e.auth_json_validate_v1, free = e.auth_json_free_v1;
      if (!(memory instanceof WebAssembly.Memory) || typeof alloc !== 'function' || typeof validate !== 'function' || typeof free !== 'function') throw new Error('unavailable');
      const ptr = Number(alloc(input.length));
      if (!Number.isSafeInteger(ptr) || ptr <= 0 || ptr % 2 !== 0) throw new Error('incompatible');
      try {
        const buffer = new Uint16Array(memory.buffer, ptr, input.length);
        for (let i = 0; i < input.length; i++) buffer[i] = input.charCodeAt(i);
        const result = Number(validate(ptr, input.length));
        if (result !== 0 && result !== 1) throw new Error('incompatible');
        return Boolean(result) === expected;
      } finally { free(ptr, input.length); }
    });
  } catch { /* Never affect proof parsing or disclose input. */ }
}

/** Raw JSON-representable snapshot shadow. A fresh instance is used per sample
 * and its entire linear memory is wiped, including parser allocations. The
 * Worker reference runs on a clone; errors and all data are discarded. */
export function shadowRawSnapshotScrub(env: RustShadowEnv | undefined, payload: unknown, usernames: unknown, workerReference: (payload: any, names: any) => unknown, candidate?: (raw: string) => unknown): void {
  try {
    compare(env, 'atlas-backup', 'raw_snapshot_scrub', () => {
      const raw = JSON.stringify({ payload, usernames });
      if (typeof raw !== 'string' || raw.length > 1_000_000) throw new Error('unsupported');
      const expected = workerReference(structuredClone(payload), structuredClone(usernames));
      if (candidate) return JSON.stringify(candidate(raw)) === JSON.stringify(expected);
      const instance = new WebAssembly.Instance(phase3Module('atlas-backup'), {});
      const e = instance.exports, memory = e.memory;
      const alloc = e.backup_scrub_alloc_v1, run = e.backup_scrub_run_v1, free = e.backup_scrub_free_v1;
      if (!(memory instanceof WebAssembly.Memory) || typeof alloc !== 'function' || typeof run !== 'function' || typeof free !== 'function') throw new Error('unavailable');
      let input = 0, output = 0, outputLength = 0;
      try {
        input = Number(alloc(raw.length));
        if (!Number.isSafeInteger(input) || input <= 0 || input % 2 !== 0) throw new Error('incompatible');
        const units = new Uint16Array(memory.buffer, input, raw.length);
        for (let i = 0; i < raw.length; i++) units[i] = raw.charCodeAt(i);
        output = Number(run(input, raw.length));
        if (!Number.isSafeInteger(output) || output <= 0 || output % 2 !== 0) throw new Error('incompatible');
        const header = new Uint16Array(memory.buffer, output, 2);
        outputLength = header[0] + header[1] * 65536;
        if (outputLength > 11_999_998) throw new Error('incompatible');
        const result = new Uint16Array(memory.buffer, output + 4, outputLength);
        let json = '';
        for (let i = 0; i < result.length; i += 8192) json += String.fromCharCode(...result.subarray(i, i + 8192));
        return JSON.stringify(JSON.parse(json)) === JSON.stringify(expected);
      } finally {
        try { if (output && outputLength <= 11_999_998) free(output, outputLength + 2); } catch { /* Wipe below. */ }
        try { if (input) free(input, raw.length); } catch { /* Wipe below. */ }
        new Uint8Array(memory.buffer).fill(0);
      }
    });
  } catch { /* Diagnostics cannot change backup data or responses. */ }
}

/** Sample public test vectors only; no live auth or restore input is read. */
export function shadowPhase3Probes(env: RustShadowEnv | undefined, candidates: Partial<Record<Phase3Crate, Candidate>> = {}): void {
  for (const crate of ['atlas-inventory', 'atlas-backup', 'atlas-auth'] as const) {
    compare(env, crate, 'synthetic_contract_v1', () => (candidates[crate] || (() => wasmProbe(crate)))() === reference(crate));
  }
}

/** Aggregate only, scoped to the current Worker isolate; no request data. */
export function getRustShadowSummary(): RustShadowSummary { return { ...counts }; }
