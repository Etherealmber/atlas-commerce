import { jsMathRound } from '../../shared/financeCore';

export type SpeedMetrics = { totalMs: number; averageMs: number; operationsPerSecond: number | null };
export type SpeedResult = {
  iterations: number;
  typescript: SpeedMetrics;
  wasm: SpeedMetrics | null;
  parity: boolean | null;
  faster: 'TypeScript' | 'Rust/WASM' | null;
  speedup: number | null;
};
type Round = (value: number) => number;
type Options = {
  iterations?: number;
  maxIterations?: number;
  warmup?: number;
  candidate?: Round | null;
  now?: () => number;
  /** Test seam; production measures the clock instead of assuming a resolution. */
  timerResolutionMs?: number | null;
};

const MIN_TIMED_MS = 10;
const MIN_CLOCK_TICKS = 20;

/** Bounded sampling: if no tick is observed, do not invent a resolution. */
function clockResolution(now: () => number): number | null {
  let previous = now();
  if (!Number.isFinite(previous)) return null;
  const ticks: number[] = [];
  for (let i = 0; i < 8192; i++) {
    const next = now();
    if (!Number.isFinite(next) || next < previous) return null;
    if (next > previous) ticks.push(next - previous);
    previous = next;
  }
  if (!ticks.length) return null;
  ticks.sort((a, b) => a - b);
  return ticks[Math.floor(ticks.length / 2)];
}

/** Benchmark identical in-memory vectors. The loaded candidate is called on every iteration. */
export function runFinanceSpeedTest({ iterations = 50_000, maxIterations = 1_000_000, warmup = 2_000, candidate = null, now = () => performance.now(), timerResolutionMs }: Options = {}): SpeedResult {
  if (!Number.isInteger(iterations) || iterations < 1 || !Number.isInteger(maxIterations) || maxIterations < iterations || maxIterations > 1_000_000 || !Number.isInteger(warmup) || warmup < 0 || warmup > 100_000) {
    throw new RangeError('Invalid benchmark batch size');
  }
  const resolution = timerResolutionMs === undefined ? clockResolution(now) : timerResolutionMs;
  const reliableResolution = resolution !== null && Number.isFinite(resolution) && resolution > 0 ? resolution : null;
  const minimumMs = reliableResolution === null ? Infinity : Math.max(MIN_TIMED_MS, MIN_CLOCK_TICKS * reliableResolution);
  const input = (i: number) => ((i * 37) % 2001 - 1000) / 10 + (i % 3 === 0 ? 0.5 : 0);
  let usable = candidate;
  for (let i = 0; i < warmup; i++) jsMathRound(input(i));
  if (usable) {
    try { for (let i = 0; i < warmup; i++) usable(input(i)); } catch { usable = null; }
  }

  let typescript!: SpeedMetrics;
  let wasm: SpeedMetrics | null = null;
  let parity: boolean | null = null;
  let count = iterations;
  for (;;) {
    const inputs = Array.from({ length: count }, (_, i) => input(i));
    const reference = new Float64Array(count);
    const output = new Float64Array(count);
    const measure = (fn: Round, out: Float64Array): SpeedMetrics => {
      const start = now();
      for (let i = 0; i < count; i++) out[i] = fn(inputs[i]);
      const elapsed = now() - start;
      const totalMs = Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : 0;
      return { totalMs, averageMs: totalMs / count, operationsPerSecond: totalMs >= minimumMs ? count * 1000 / totalMs : null };
    };
    typescript = measure(jsMathRound, reference);
    wasm = null;
    parity = null;
    if (usable) {
      try {
        wasm = measure(usable, output);
        parity = reference.every((value, i) => value === output[i]);
      } catch { usable = null; /* Never report a failed candidate as WASM. */ }
    }
    if (reliableResolution === null || count >= maxIterations || (typescript.operationsPerSecond !== null && (!usable || wasm?.operationsPerSecond !== null))) break;
    count = Math.min(maxIterations, count * 2);
  }

  let faster: SpeedResult['faster'] = null;
  let speedup: number | null = null;
  if (wasm && parity && reliableResolution !== null && typescript.operationsPerSecond !== null && wasm.operationsPerSecond !== null) {
    const difference = Math.abs(wasm.totalMs - typescript.totalMs);
    // Do not call equal or near-equal samples a winner (or a 1.00× tie).
    if (difference > Math.max(2 * reliableResolution, 0.05 * Math.max(wasm.totalMs, typescript.totalMs))) {
      faster = wasm.totalMs < typescript.totalMs ? 'Rust/WASM' : 'TypeScript';
      speedup = Math.max(wasm.totalMs, typescript.totalMs) / Math.min(wasm.totalMs, typescript.totalMs);
    }
  }
  return { iterations: count, typescript, wasm, parity, faster, speedup };
}

/** Shared browser loader seam for testing real compiled bytes and invalid modules. */
export async function financeBenchmarkFromBytes(bytes: BufferSource): Promise<Round | null> {
  try {
    const module = await WebAssembly.compile(bytes);
    if (WebAssembly.Module.imports(module).length) return null;
    const instance = new WebAssembly.Instance(module, {});
    const { fc_abi_version: abi, fc_round_dh: round } = instance.exports;
    if (typeof abi !== 'function' || abi() !== 2 || typeof round !== 'function') return null;
    return round as Round;
  } catch { return null; }
}

/** Load only the optional static build artifact, on demand. Never attach it to the live engine. */
export async function loadFinanceBenchmarkWasm(): Promise<Round | null> {
  try {
    const modules = import.meta.glob('../../worker/wasm/atlas_finance_core.wasm', { query: '?url', import: 'default' }) as Record<string, () => Promise<string>>;
    const load = Object.values(modules)[0];
    if (!load) return null;
    const response = await fetch(await load());
    if (!response.ok) return null;
    return await financeBenchmarkFromBytes(await response.arrayBuffer());
  } catch { return null; }
}
