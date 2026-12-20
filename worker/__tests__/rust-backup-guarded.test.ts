import { describe, expect, it, vi } from 'vitest';
import { guardedBackupDigest } from '../lib/rustShadowDiagnostics';

describe('default-off backup digest guard', () => {
  it('uses no candidate unless the explicit flag is exactly true', () => {
    const candidate = vi.fn(() => 1);
    for (const env of [undefined, {}, { RUST_BACKUP_GUARDED_ENABLED: 'false' }, { RUST_BACKUP_GUARDED_ENABLED: 'TRUE' }]) {
      expect(guardedBackupDigest(env, 'private-snapshot', 'private-hash', false, candidate)).toBe(false);
    }
    expect(candidate).not.toHaveBeenCalled();
  });
  it('requires agreement with the Worker and fails safe without logging data', () => {
    const env = { RUST_BACKUP_GUARDED_ENABLED: 'true' };
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      expect(guardedBackupDigest(env, 'private-snapshot', 'private-hash', true, () => 1)).toBe(true);
      expect(guardedBackupDigest(env, 'private-snapshot', 'private-hash', false, () => 0)).toBe(false);
      expect(guardedBackupDigest(env, 'private-snapshot', 'private-hash', true, () => 0)).toBe(true);
      expect(guardedBackupDigest(env, 'private-snapshot', 'private-hash', false, () => 1)).toBe(false);
      expect(guardedBackupDigest(env, 'private-snapshot', 'private-hash', true, () => 2)).toBe(true);
      expect(guardedBackupDigest(env, 'private-snapshot', 'private-hash', false, () => { throw new Error('private-error'); })).toBe(false);
      expect(log.mock.calls.map(call => (call[1] as any).code)).toEqual(['MATCH', 'MATCH', 'MISMATCH', 'MISMATCH', 'FALLBACK', 'FALLBACK']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
      log.mockImplementation(() => { throw new Error('private-log-error'); });
      expect(guardedBackupDigest(env, 'private-snapshot', 'private-hash', true, () => 1)).toBe(true);
      expect(guardedBackupDigest(env, 'private-snapshot', 'private-hash', false, () => { throw new Error(); })).toBe(false);
    } finally { log.mockRestore(); }
  });
});
