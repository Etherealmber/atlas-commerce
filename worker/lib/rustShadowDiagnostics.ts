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

/** A single allowlisted check: dashboard balance whole-dirham rounding.
 * The result and all exception details are intentionally discarded. The
 * reference is independent Math.round, not the active finance engine.
 */
export function shadowDashboardBalance(env: RustShadowEnv | undefined, value: number, candidate?: (n: number) => number): void {
  try {
    if (env?.RUST_SHADOW_ENABLED !== 'true') return;
    const rate = Number(env.RUST_SHADOW_SAMPLE_RATE);
    if (!Number.isFinite(rate) || rate <= 0 || rate > 1 || Math.random() >= rate || !Number.isFinite(value)) return;
    const started = performance.now();
    let code: ShadowCode = 'CANDIDATE_ERROR';
    try {
      const wasm = candidate || ((n: number) => (financeWasm().exports.fc_round_dh as (v: number) => number)(n));
      const actual = wasm(value);
      code = Number.isFinite(actual) && actual === Math.round(value) ? 'MATCH' : 'MISMATCH';
    } catch { /* Do not retain or log errors, inputs, or outputs. */ }
    counts.checks++;
    if (code === 'MATCH') counts.matches++;
    else if (code === 'MISMATCH') counts.mismatches++;
    else counts.errors++;
    const durationMs = Math.max(0, Math.min(60_000, Math.round(performance.now() - started)));
    try { console.info('[rust-shadow]', { crate: 'atlas-finance-core', check: 'dashboard_balance_round_dh', match: code === 'CANDIDATE_ERROR' ? null : code === 'MATCH', durationMs, code }); } catch { /* Diagnostics must never affect a response. */ }
  } catch { /* Includes sampling, clock and runtime failures. */ }
}

/** Aggregate only, scoped to the current Worker isolate; no request data. */
export function getRustShadowSummary(): RustShadowSummary { return { ...counts }; }
