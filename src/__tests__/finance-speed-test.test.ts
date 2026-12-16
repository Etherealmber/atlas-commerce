import { describe, expect, it } from 'vitest';
import { runFinanceSpeedTest } from '../lib/financeSpeedTest';

function clock(...times: number[]) { return () => times.shift() ?? 0; }

describe('local finance benchmark', () => {
  it('measures both implementations on identical inputs and reports parity and speedup', () => {
    const result = runFinanceSpeedTest({ iterations: 10, warmup: 2, candidate: Math.round, now: clock(0, 10, 20, 25) });
    expect(result.typescript).toEqual({ totalMs: 10, averageMs: 1, operationsPerSecond: 1000 });
    expect(result.wasm).toEqual({ totalMs: 5, averageMs: 0.5, operationsPerSecond: 2000 });
    expect(result).toMatchObject({ iterations: 10, parity: true, faster: 'Rust/WASM', speedup: 2 });
  });
  it('does not claim a winner when implementations disagree', () => {
    const result = runFinanceSpeedTest({ iterations: 10, candidate: () => 999, now: clock(0, 2, 3, 4) });
    expect(result).toMatchObject({ parity: false, faster: null, speedup: null });
  });
  it('handles missing or failing wasm and zero-resolution timers', () => {
    const missing = runFinanceSpeedTest({ iterations: 2, now: clock(1, 1) });
    expect(missing).toMatchObject({ wasm: null, parity: null, faster: null, typescript: { operationsPerSecond: null } });
    const broken = runFinanceSpeedTest({ iterations: 2, candidate: () => { throw new Error('private'); }, now: clock(0, 1) });
    expect(broken.wasm).toBeNull();
    const zero = runFinanceSpeedTest({ iterations: 2, candidate: Math.round, now: clock(0, 0, 1, 2) });
    expect(zero.faster).toBeNull();
  });
  it('reports TypeScript and equal-time winners and validates batch size', () => {
    expect(runFinanceSpeedTest({ iterations: 1, candidate: Math.round, now: clock(0, 1, 2, 6) }).faster).toBe('TypeScript');
    expect(runFinanceSpeedTest({ iterations: 1, candidate: Math.round, now: clock(0, 1, 2, 3) }).faster).toBe('tie');
    expect(() => runFinanceSpeedTest({ iterations: 0 })).toThrow(RangeError);
  });
});
