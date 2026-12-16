import { describe, expect, it, vi } from 'vitest';
import { getRustShadowSummary, shadowDashboardBalance } from '../lib/rustShadowDiagnostics';

describe('optional Rust shadow diagnostics', () => {
  it('is off by default and rejects invalid sampling rates', () => {
    const candidate = vi.fn(() => 1);
    for (const env of [undefined, {}, { RUST_SHADOW_ENABLED: 'true' }, { RUST_SHADOW_ENABLED: 'true', RUST_SHADOW_SAMPLE_RATE: '2' }, { RUST_SHADOW_ENABLED: 'false', RUST_SHADOW_SAMPLE_RATE: '1' }]) shadowDashboardBalance(env, 1.2, candidate);
    expect(candidate).not.toHaveBeenCalled();
  });
  it('records safe matches, mismatches and failures without leaking any inputs or errors', () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const before = getRustShadowSummary();
    const env = { RUST_SHADOW_ENABLED: 'true', RUST_SHADOW_SAMPLE_RATE: '1' };
    const secret = 'token-secret-private-payload-url';
    try {
      shadowDashboardBalance(env, 12345.678, Math.round);
      shadowDashboardBalance(env, 12345.678, () => 0);
      expect(() => shadowDashboardBalance(env, 12345.678, () => { throw new Error(secret); })).not.toThrow();
      expect(getRustShadowSummary()).toEqual({ checks: before.checks + 3, matches: before.matches + 1, mismatches: before.mismatches + 1, errors: before.errors + 1 });
      expect(log.mock.calls.map((call) => (call[1] as any).code)).toEqual(['MATCH', 'MISMATCH', 'CANDIDATE_ERROR']);
      const output = JSON.stringify(log.mock.calls);
      expect(output).not.toContain(secret);
      expect(output).not.toContain('12345');
      expect(output).not.toContain('https://');
    } finally { log.mockRestore(); }
  });
  it('treats an unavailable compiled module as a harmless candidate error', () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      expect(() => shadowDashboardBalance({ RUST_SHADOW_ENABLED: 'true', RUST_SHADOW_SAMPLE_RATE: '1' }, 2.1, () => { throw new Error('unavailable'); })).not.toThrow();
      expect(log).toHaveBeenCalledWith('[rust-shadow]', expect.objectContaining({ code: 'CANDIDATE_ERROR', match: null }));
    } finally { log.mockRestore(); }
  });
});
