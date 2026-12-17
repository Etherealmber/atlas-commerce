import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { financeBenchmarkFromBytes, loadFinanceBenchmarkWasm, runFinanceSpeedTest } from '../lib/financeSpeedTest';

const path = 'worker/wasm/atlas_finance_core.wasm';
const required = process.env.ATLAS_REQUIRE_WASM === '1';
describe('Phase 3 Speed Test WASM readiness', () => {
  it('treats invalid or incompatible bytes as unavailable', async () => {
    expect(await financeBenchmarkFromBytes(new Uint8Array([0, 1, 2]))).toBeNull();
    expect(await financeBenchmarkFromBytes(new Uint8Array([0,97,115,109,1,0,0,0]))).toBeNull();
  });
  it.skipIf(!required && !existsSync(path))('runs the real compiled finance module through the browser loader and benchmark', async () => {
    expect(existsSync(path), 'finance WASM is required in CI').toBe(true);
    const bytes = new Uint8Array(readFileSync(path));
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(bytes));
    let candidate;
    try {
      candidate = await loadFinanceBenchmarkWasm();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(typeof fetcher.mock.calls[0][0]).toBe('string');
    } finally { fetcher.mockRestore(); }
    expect(candidate).not.toBeNull();
    const result = runFinanceSpeedTest({ candidate, iterations: 1000 });
    expect(result.wasm).not.toBeNull();
    expect(result.parity).toBe(true);
    expect(result.wasm!.totalMs).toBeGreaterThanOrEqual(0);
  });
});
