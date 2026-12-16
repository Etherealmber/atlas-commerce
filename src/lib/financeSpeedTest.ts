import { jsMathRound } from '../../shared/financeCore';

export type SpeedMetrics = { totalMs: number; averageMs: number; operationsPerSecond: number | null };
export type SpeedResult = {
  iterations: number;
  typescript: SpeedMetrics;
  wasm: SpeedMetrics | null;
  parity: boolean | null;
  faster: 'TypeScript' | 'Rust/WASM' | 'tie' | null;
  speedup: number | null;
};
type Round = (value: number) => number;
type Options = { iterations?: number; warmup?: number; candidate?: Round | null; now?: () => number };

/** Benchmark the same deterministic inputs; candidate and reference never touch app state. */
export function runFinanceSpeedTest({ iterations = 1000, warmup = 100, candidate = null, now = () => performance.now() }: Options = {}): SpeedResult {
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1_000_000 || !Number.isInteger(warmup) || warmup < 0 || warmup > 100_000) {
    throw new RangeError('Invalid benchmark batch size');
  }
  const inputs = Array.from({ length: iterations }, (_, i) => ((i * 37) % 2001 - 1000) / 10 + (i % 3 === 0 ? 0.5 : 0));
  const reference = new Float64Array(iterations);
  const output = new Float64Array(iterations);
  let usable = candidate;
  for (let i = 0; i < warmup; i++) jsMathRound(inputs[i % iterations]);
  if (usable) {
    try { for (let i = 0; i < warmup; i++) usable(inputs[i % iterations]); } catch { usable = null; }
  }
  const measure = (fn: Round, out: Float64Array): SpeedMetrics => {
    const start = now();
    for (let i = 0; i < iterations; i++) out[i] = fn(inputs[i]);
    const totalMs = Math.max(0, now() - start);
    return { totalMs, averageMs: totalMs / iterations, operationsPerSecond: totalMs > 0 ? iterations * 1000 / totalMs : null };
  };
  const typescript = measure(jsMathRound, reference);
  let wasm: SpeedMetrics | null = null;
  let parity: boolean | null = null;
  if (usable) {
    try {
      wasm = measure(usable, output);
      parity = reference.every((value, i) => value === output[i]);
    } catch { /* A broken candidate is unavailable, not a benchmark failure. */ }
  }
  let faster: SpeedResult['faster'] = null;
  let speedup: number | null = null;
  if (wasm && parity && wasm.totalMs > 0 && typescript.totalMs > 0) {
    faster = wasm.totalMs === typescript.totalMs ? 'tie' : wasm.totalMs < typescript.totalMs ? 'Rust/WASM' : 'TypeScript';
    speedup = Math.max(wasm.totalMs, typescript.totalMs) / Math.min(wasm.totalMs, typescript.totalMs);
  }
  return { iterations, typescript, wasm, parity, faster, speedup };
}

/** Load only the optional static build artifact, on demand. Never attach it to the live engine. */
export async function loadFinanceBenchmarkWasm(): Promise<Round | null> {
  try {
    const modules = import.meta.glob('../../worker/wasm/atlas_finance_core.wasm', { query: '?url', import: 'default' }) as Record<string, () => Promise<string>>;
    const load = Object.values(modules)[0];
    if (!load) return null;
    const response = await fetch(await load());
    if (!response.ok) return null;
    const module = await WebAssembly.compile(await response.arrayBuffer());
    if (WebAssembly.Module.imports(module).length) return null;
    const instance = new WebAssembly.Instance(module, {});
    const { fc_abi_version: abi, fc_round_dh: round } = instance.exports;
    if (typeof abi !== 'function' || abi() !== 2 || typeof round !== 'function') return null;
    return (value: number) => Number(round(value));
  } catch { return null; }
}
