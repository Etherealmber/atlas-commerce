/** Optional, isolate-local diagnostics. Never affects authorization or results. */
export type RustShadowEnv = { RUST_SHADOW_ENABLED?: string; RUST_SHADOW_SAMPLE_RATE?: string };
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
function phase3Wasm(crate: Phase3Crate): WebAssembly.Instance {
  if (phase3Instances[crate]) return phase3Instances[crate]!;
  const maps: Record<Phase3Crate, WasmMap> = {
    'atlas-inventory': import.meta.glob('../wasm/atlas_inventory.wasm', { eager: true, import: 'default' }) as WasmMap,
    'atlas-backup': import.meta.glob('../wasm/atlas_backup.wasm', { eager: true, import: 'default' }) as WasmMap,
    'atlas-auth': import.meta.glob('../wasm/atlas_auth.wasm', { eager: true, import: 'default' }) as WasmMap,
  };
  const entry = Object.values(maps[crate])[0];
  const module = entry instanceof WebAssembly.Module ? entry : entry?.default;
  if (!(module instanceof WebAssembly.Module) || WebAssembly.Module.imports(module).length) throw new Error('unavailable');
  const instance = new WebAssembly.Instance(module, {});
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

/** Sample public test vectors only; no live auth or restore input is read. */
export function shadowPhase3Probes(env: RustShadowEnv | undefined, candidates: Partial<Record<Phase3Crate, Candidate>> = {}): void {
  for (const crate of ['atlas-inventory', 'atlas-backup', 'atlas-auth'] as const) {
    compare(env, crate, 'synthetic_contract_v1', () => (candidates[crate] || (() => wasmProbe(crate)))() === reference(crate));
  }
}

/** Aggregate only, scoped to the current Worker isolate; no request data. */
export function getRustShadowSummary(): RustShadowSummary { return { ...counts }; }
