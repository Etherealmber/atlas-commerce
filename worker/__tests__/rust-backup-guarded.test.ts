import { describe, expect, it, vi } from 'vitest';
import { guardedBackupDigest } from '../lib/rustShadowDiagnostics';

describe('default-on backup digest guard', () => {
  it('runs by default and disables only on explicit false or zero', () => {
    const candidate = vi.fn(() => 1);
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const env of [undefined, {}, { RUST_BACKUP_GUARDED_ENABLED: 'true' }, { RUST_BACKUP_GUARDED_ENABLED: 'TRUE' }, { RUST_BACKUP_GUARDED_ENABLED: '' }]) {
        expect(guardedBackupDigest(env, 'private-snapshot', 'private-hash', true, candidate)).toBe(true);
      }
      expect(candidate).toHaveBeenCalledTimes(5);
      candidate.mockClear();
      for (const setting of ['false', '0']) {
        for (const workerResult of [true, false]) {
          expect(guardedBackupDigest({ RUST_BACKUP_GUARDED_ENABLED: setting }, 'private-snapshot', 'private-hash', workerResult, candidate)).toBe(workerResult);
        }
      }
      expect(candidate).not.toHaveBeenCalled();
      expect(log.mock.calls).toHaveLength(5); // explicit rollback is silent
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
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
