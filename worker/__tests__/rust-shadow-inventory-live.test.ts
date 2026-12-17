import { describe, expect, it, vi } from 'vitest';
import { shadowInventoryMovement } from '../lib/rustShadowDiagnostics';

const env = { RUST_SHADOW_ENABLED: 'true', RUST_SHADOW_SAMPLE_RATE: '1' };
const base = { previous: 10, revision: 3, allowNegative: false, kind: 0 as const, quantity: 2.5, observed: 0 };
describe('live inventory shadow safety', () => {
  it('is disabled by default and rejects unrepresentable revisions without calling WASM', () => {
    const candidate = vi.fn(() => ({ status: 0 as const, delta: 2.5, quantity: 12.5 }));
    shadowInventoryMovement(undefined, base, { status: 0, delta: 2.5, quantity: 12.5 }, candidate);
    shadowInventoryMovement(env, { ...base, revision: 0x100000000 }, { status: 0, delta: 2.5, quantity: 12.5 }, candidate);
    expect(candidate).not.toHaveBeenCalled();
  });
  it('compares live outcomes and logs only fixed codes on mismatch or errors', () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const secret = 'secret-payload-user-token';
    try {
      shadowInventoryMovement(env, base, { status: 0, delta: 2.5, quantity: 12.5 }, () => ({ status: 0, delta: 2.5, quantity: 12.5 }));
      shadowInventoryMovement(env, base, { status: 0, delta: 2.5, quantity: 12.5 }, () => ({ status: 0, delta: 2.5, quantity: 99 }));
      expect(() => shadowInventoryMovement(env, base, { status: 0, delta: 2.5, quantity: 12.5 }, () => { throw Error(secret); })).not.toThrow();
      expect(log.mock.calls.map(call => (call[1] as any).code)).toEqual(['MATCH', 'MISMATCH', 'CANDIDATE_ERROR']);
      const output = JSON.stringify(log.mock.calls);
      expect(output).not.toContain(secret);
      expect(output).not.toContain('12.5');
      expect(output).not.toContain('2.5');
    } finally { log.mockRestore(); }
  });
});
