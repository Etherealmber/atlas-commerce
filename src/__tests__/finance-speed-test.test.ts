import { describe, expect, it, vi } from 'vitest';
import { financeBenchmarkFromBytes, runFinanceSpeedTest } from '../lib/financeSpeedTest';

function clock(...times: number[]) { return () => times.shift() ?? 0; }
const base = { iterations: 10, maxIterations: 10, warmup: 0, timerResolutionMs: 0.01 };

describe('local finance benchmark — timing and parity', () => {
  it('measures the same inputs and only reports a winner for sufficiently long samples', () => {
    const candidate = vi.fn(Math.round);
    const result = runFinanceSpeedTest({ ...base, candidate, now: clock(0, 40, 50, 70) });
    expect(candidate).toHaveBeenCalledTimes(10);
    expect(result.typescript).toEqual({ totalMs: 40, averageMs: 4, operationsPerSecond: 250 });
    expect(result.wasm).toEqual({ totalMs: 20, averageMs: 2, operationsPerSecond: 500 });
    expect(result).toMatchObject({ iterations: 10, parity: true, faster: 'Rust/WASM', speedup: 2 });
  });
  it('does not claim a winner when outputs differ', () => {
    const result = runFinanceSpeedTest({ ...base, candidate: () => 999, now: clock(0, 20, 30, 45) });
    expect(result).toMatchObject({ parity: false, faster: null, speedup: null });
  });
  it('reports missing or failing WASM as unavailable', () => {
    const missing = runFinanceSpeedTest({ ...base, now: clock(0, 20) });
    expect(missing).toMatchObject({ wasm: null, parity: null, faster: null });
    const broken = runFinanceSpeedTest({ ...base, candidate: () => { throw new Error('private'); }, now: clock(0, 20, 30) });
    expect(broken).toMatchObject({ wasm: null, parity: null, faster: null });
  });
  it('suppresses rates and multiplier for zero, tiny, single-tick or unknown resolution', () => {
    for (const [resolution, end] of [[0.1, 0], [0.1, 0.2], [100, 100], [null, 500]] as const) {
      const result = runFinanceSpeedTest({ ...base, timerResolutionMs: resolution, candidate: Math.round, now: clock(0, end, 1000, 1000 + end) });
      expect(result.typescript.operationsPerSecond).toBeNull();
      expect(result.wasm?.operationsPerSecond).toBeNull();
      expect(result.faster).toBeNull();
      expect(result.speedup).toBeNull();
    }
  });
  it('detects clamped and stalled clocks rather than assuming fine resolution', () => {
    let reads = 0;
    const clamped = () => Math.floor(reads++ / 1000) * 100;
    const result = runFinanceSpeedTest({ iterations: 10, maxIterations: 10, warmup: 0, candidate: Math.round, now: clamped });
    expect(result.typescript.operationsPerSecond).toBeNull();
    expect(result.wasm?.operationsPerSecond).toBeNull();
    const stalled = runFinanceSpeedTest({ iterations: 10, maxIterations: 10, warmup: 0, candidate: Math.round, now: () => 0 });
    expect(stalled).toMatchObject({ faster: null, speedup: null, typescript: { operationsPerSecond: null } });
  });
  it('does not invent a tie or winner for equal or near-equal measurements', () => {
    for (const end of [50, 51]) {
      const result = runFinanceSpeedTest({ ...base, candidate: Math.round, now: clock(0, 50, 100, 100 + end) });
      expect(result).toMatchObject({ parity: true, faster: null, speedup: null });
    }
  });
  it('grows both batches up to the cap when timings are too short', () => {
    const candidate = vi.fn(Math.round);
    const result = runFinanceSpeedTest({ ...base, iterations: 10, maxIterations: 40, candidate, now: clock(0, 1, 2, 3, 10, 11, 12, 13, 20, 40, 50, 70) });
    expect(result.iterations).toBe(40);
    expect(candidate).toHaveBeenCalledTimes(70);
    expect(result.parity).toBe(true);
    expect(result.typescript.operationsPerSecond).toBe(2000);
    expect(result.faster).toBeNull();
  });
  it('uses a 50,000-iteration initial batch and rejects invalid sizes', () => {
    const result = runFinanceSpeedTest({ timerResolutionMs: null, warmup: 0, now: clock(0, 1) });
    expect(result.iterations).toBe(50_000);
    expect(() => runFinanceSpeedTest({ iterations: 0 })).toThrow(RangeError);
    expect(() => runFinanceSpeedTest({ iterations: 100, maxIterations: 10 })).toThrow(RangeError);
  });
});

describe('actual WebAssembly execution in the benchmark', () => {
  it('calls an instantiated WASM export for every iteration and checks its actual outputs', async () => {
    // Tiny test module: ABI version 2; the f64 export returns its input unchanged.
    // It is a WebAssembly fixture, not the compiled Atlas finance crate.
    const section = (id: number, bytes: number[]) => [id, bytes.length, ...bytes];
    const name = (text: string) => [text.length, ...Array.from(text, ch => ch.charCodeAt(0))];
    const bytes = new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0,
      ...section(1, [2, 0x60, 0, 1, 0x7f, 0x60, 1, 0x7c, 1, 0x7c]),
      ...section(3, [2, 0, 1]),
      ...section(7, [2, ...name('fc_abi_version'), 0, 0, ...name('fc_round_dh'), 0, 1]),
      ...section(10, [2, 4, 0, 0x41, 2, 0x0b, 4, 0, 0x20, 0, 0x0b]),
    ]);
    const wasm = await financeBenchmarkFromBytes(bytes);
    expect(wasm).not.toBeNull();
    const counted = vi.fn(wasm!);
    const result = runFinanceSpeedTest({ ...base, candidate: counted, now: clock(0, 20, 30, 50) });
    expect(counted).toHaveBeenCalledTimes(10);
    expect(result.parity).toBe(false);
    expect(result.faster).toBeNull();
  });
});
