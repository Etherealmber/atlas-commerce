import { describe, expect, it, vi } from 'vitest';
import { getRustShadowSummary, shadowDashboardBalance, shadowPhase3Probes } from '../lib/rustShadowDiagnostics';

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

describe('Phase 3 synthetic shadow comparisons', () => {
  it('does nothing without opt-in and never calls candidates', () => {
    const candidate = vi.fn(() => 7);
    shadowPhase3Probes(undefined, { 'atlas-inventory': candidate, 'atlas-backup': candidate, 'atlas-auth': candidate });
    expect(candidate).not.toHaveBeenCalled();
  });
  for (const [crate, expected] of [['atlas-inventory', 7], ['atlas-backup', 7], ['atlas-auth', 63]] as const) {
    it(`${crate}: records match, mismatch and sanitized error without request data`, () => {
      const log = vi.spyOn(console, 'info').mockImplementation(() => {});
      const env = { RUST_SHADOW_ENABLED: 'true', RUST_SHADOW_SAMPLE_RATE: '1' };
      const secret = 'private-secret-payload-99471';
      try {
        const before = getRustShadowSummary();
        const run = (fn: () => number) => shadowPhase3Probes(env, { 'atlas-inventory': () => 7, 'atlas-backup': () => 7, 'atlas-auth': () => 63, [crate]: fn });
        run(() => expected); run(() => -1); run(() => { throw new Error(secret); });
        const entries = log.mock.calls.map(call => call[1] as any).filter(entry => entry.crate === crate);
        expect(entries.map(entry => entry.code)).toEqual(['MATCH', 'MISMATCH', 'CANDIDATE_ERROR']);
        expect(getRustShadowSummary()).toMatchObject({ checks: before.checks + 9, matches: before.matches + 7, mismatches: before.mismatches + 1, errors: before.errors + 1 });
        expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
      } finally { log.mockRestore(); }
    });
  }
});
