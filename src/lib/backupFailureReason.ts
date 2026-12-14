import type { BackupFailureReason } from '../../shared/backupDiagnostics';

const LABELS: Record<BackupFailureReason, string> = {
  snapshot_incomplete: 'Capture D1 incomplète',
  snapshot_schema_changed: 'Le schéma a changé pendant la capture',
  snapshot_row_limit: 'Limite de lignes du snapshot dépassée',
  snapshot_size_limit: 'Limite de taille du snapshot dépassée',
  snapshot_schema_unavailable: 'Schéma indisponible pendant la capture',
  tombstones_invalid: 'État de suppression des comptes invalide',
  tombstones_unavailable: 'État de suppression des comptes inaccessible',
  tombstones_changed: 'État de suppression modifié pendant la capture',
  receipt_snapshot_incomplete: 'Capture des opérations de reçu incomplète',
  receipt_snapshot_tables_missing: 'Tables liées aux reçus manquantes',
  bank_match_snapshot_incomplete: 'Capture des rapprochements bancaires incomplète',
  database_read_failed: 'Échec de lecture D1 (détail technique masqué)',
  unknown: 'Cause non classifiée',
};

export function backupFailureReasonLabel(reason?: BackupFailureReason | string | null): string | null {
  if (!reason) return null;
  return Object.hasOwn(LABELS, reason) ? LABELS[reason as BackupFailureReason] : null;
}
