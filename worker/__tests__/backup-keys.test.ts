import { expect, it } from 'vitest';
import { BACKUP_SNAPSHOT_PREFIX, LEGACY_BACKUP_SNAPSHOT_PREFIX, isBackupSnapshotKey } from '../../shared/backupKeys';

it('recognizes current and legacy encrypted snapshot archives only', () => {
  expect(isBackupSnapshotKey(`${BACKUP_SNAPSHOT_PREFIX}atlas-2026-12-11T00-00-00-000Z-uuid.abk`)).toBe(true);
  expect(isBackupSnapshotKey(`${LEGACY_BACKUP_SNAPSHOT_PREFIX}atlas-2026-12-11T00-00-00-000Z-uuid.abk`)).toBe(true);
  expect(isBackupSnapshotKey('backups/latest.abk')).toBe(false);
  expect(isBackupSnapshotKey('backups/pre-revert/atlas-prerevert-uuid.abk')).toBe(false);
  expect(isBackupSnapshotKey(`${BACKUP_SNAPSHOT_PREFIX}nested/atlas-2026-12-11.abk`)).toBe(false);
  expect(isBackupSnapshotKey(`${LEGACY_BACKUP_SNAPSHOT_PREFIX}manifest.json`)).toBe(false);
  expect(isBackupSnapshotKey('other/atlas-2026-12-11.abk')).toBe(false);
});
