import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { shadowInventoryMovement } from '../lib/rustShadowDiagnostics';

// This mirror covers the numerical branch in stock.ts, not JS input coercion,
// route responses, or persistence. It is not a production integration test.
const wasmPath = resolve('rust/target/wasm32-unknown-unknown/release/atlas_inventory.wasm');
const required = process.env.ATLAS_REQUIRE_WASM === '1';
type Move = [number, number, number, number, number, number];
function tsMirror([previous, revision, negative, kind, quantity, observed]: Move) {
  if (!Number.isFinite(quantity) || (kind === 2 ? quantity < 0 : quantity <= 0)) return { status: 1 };
  if (kind === 1 && !negative && previous - quantity < -1e-9) return { status: 2 };
  if (kind === 2 && observed !== revision) return { status: 3 };
  const delta = kind === 0 ? quantity : kind === 1 ? -quantity : quantity - previous;
  const next = kind === 2 ? quantity : kind === 1 && !negative ? Math.max(0, previous + delta) : previous + delta;
  return { status: 0, delta, next };
}

describe('inventory WASM numerical parity', () => {
  it.skipIf(!required && !existsSync(wasmPath))('compares receive, issue and count with the TypeScript mirror', async () => {
    if (!existsSync(wasmPath)) {
      if (required) throw new Error(`Required inventory WASM missing: ${wasmPath}`);
      return;
    }
    const bytes = new Uint8Array(readFileSync(wasmPath));
    const module = await WebAssembly.compile(bytes);
    const instance = await WebAssembly.instantiate(module, {});
    const exp = instance.exports as unknown as {
      inventory_abi_version: () => number;
      inventory_status: (...args: Move) => number;
      inventory_delta: (...args: Move) => number;
      inventory_quantity: (...args: Move) => number;
    };
    expect(exp.inventory_abi_version()).toBe(1);
    const cases: Move[] = [
      [10, 3, 0, 0, 2.5, 0], [10, 3, 0, 1, 2.5, 0],
      [1, 3, 0, 1, 2, 0], [1, 3, 1, 1, 2, 0],
      [1, 3, 0, 1, 1 + 5e-10, 0], [1, 3, 0, 1, 1 + 2e-9, 0],
      [4, 9, 0, 2, 0, 9], [4, 9, 0, 2, 5, 8],
      ...[NaN, Infinity, -1, 0].flatMap((q): Move[] => [[1, 1, 0, 0, q, 0], [1, 1, 0, 1, q, 0], [1, 1, 0, 2, q, 0]]),
    ];
    for (const args of cases) {
      const expected = tsMirror(args);
      expect(exp.inventory_status(...args)).toBe(expected.status);
      if (expected.status === 0) {
        expect(exp.inventory_delta(...args)).toBe(expected.delta);
        expect(exp.inventory_quantity(...args)).toBe(expected.next);
      }
      const [previous, revision, negative, kind, quantity, observed] = args;
      const log = vi.spyOn(console, 'info').mockImplementation(() => {});
      try {
        shadowInventoryMovement({ RUST_SHADOW_ENABLED: 'true', RUST_SHADOW_SAMPLE_RATE: '1' },
          { previous, revision, allowNegative: Boolean(negative), kind: kind as 0 | 1 | 2, quantity, observed },
          { status: expected.status as 0 | 1 | 2 | 3, delta: expected.delta, quantity: expected.next },
          input => {
            const a: Move = [input.previous, input.revision, Number(input.allowNegative), input.kind, input.quantity, input.observed];
            const status = exp.inventory_status(...a) as 0 | 1 | 2 | 3;
            return status === 0 ? { status, delta: exp.inventory_delta(...a), quantity: exp.inventory_quantity(...a) } : { status };
          });
        expect(log).toHaveBeenCalledWith('[rust-shadow]', expect.objectContaining({ check: 'live_movement_v1', code: 'MATCH' }));
      } finally { log.mockRestore(); }

    }
  });
});
