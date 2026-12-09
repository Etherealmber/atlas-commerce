import { translate } from '../i18n/core';

/** Codes are supplied by our worker; do not display arbitrary error text or snapshot contents. */
export function describeRestoreFailure(job: { error?: unknown; message?: unknown }): string {
  const code = typeof job.error === 'string' && /^[A-Z][A-Z0-9_]{1,70}$/.test(job.error) ? job.error : '';
  const explanation: Record<string, string> = {
    RESTORE_SECURITY_TABLE_BLOCKED: 'Cette sauvegarde contient des comptes ou des paramètres de sécurité. Choisissez la restauration des données métier pour les conserver.',
    RESTORE_INVALID_TABLE: 'La sauvegarde contient des données ou colonnes incompatibles avec la base actuelle.',
    RESTORE_SCHEMA_UNAVAILABLE: 'Une table de la sauvegarde est absente de la base actuelle.',
    RESTORE_SAFETY_SNAPSHOT_INVALID: 'Le point de sécurité est indisponible ou ne correspond pas aux données actuelles.',
    RESTORE_RECEIPT_GROUP_INCOMPLETE: 'Les données de réception de cette sauvegarde sont incomplètes.',
    RESTORE_TOO_LARGE: 'La sauvegarde ou la base dépasse la limite de restauration prise en charge.',
    RESTORE_OMITTED_TABLE_NOT_EMPTY: 'Une table métier absente de cette ancienne sauvegarde contient des données actuelles. La restauration est refusée pour éviter une perte ou une incohérence ; utilisez une sauvegarde plus récente.',
    RESTORE_FOREIGN_KEY_CONSTRAINT: 'La sauvegarde ou les données conservées contiennent une relation incompatible entre tables. La restauration a été annulée sans modification partielle.',
    RESTORE_BATCH_FAILED: 'Le contrôle de sécurité ou une contrainte de la base a refusé la transaction. Aucune modification partielle n’a été publiée.',
    BACKUP_INVALID: 'La sauvegarde est illisible ou sa clé de chiffrement ne correspond pas.',
    BACKUP_EMPTY: 'La sauvegarde ne contient aucune table exploitable.',
  };
  const message = explanation[code] || (typeof job.message === 'string' && job.message && !/^RESTORE_[A-Z_]+$/.test(job.message) ? job.message : 'Restauration refusée. Vérifiez la sauvegarde et le point de sécurité.');
  return code ? `${translate(message)} (${code})` : translate(message);
}
