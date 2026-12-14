/** Snapshot archive layout. Both prefixes are intentionally supported while
 * legacy 30m objects age out; restore and erasure must remain backward-compatible. */
export const BACKUP_SNAPSHOT_PREFIX = 'backups/snapshots/';
export const LEGACY_BACKUP_SNAPSHOT_PREFIX = 'backups/30m/';

export function isBackupSnapshotKey(value: unknown): boolean {
  const key = String(value || '');
  if (!key.endsWith('.abk')) return false;
  const relative = key.startsWith(BACKUP_SNAPSHOT_PREFIX)
    ? key.slice(BACKUP_SNAPSHOT_PREFIX.length)
    : key.startsWith(LEGACY_BACKUP_SNAPSHOT_PREFIX)
      ? key.slice(LEGACY_BACKUP_SNAPSHOT_PREFIX.length)
      : '';
  return !!relative && !relative.includes('/') && /^atlas-.+\.abk$/.test(relative);
}
