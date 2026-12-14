import './backup-panel.css';
import { isBackupSnapshotKey } from '../../../shared/backupKeys';
import { t as translate } from '../../i18n/core';
import { backupFailureReasonLabel } from '../../lib/backupFailureReason';

type BackupItem = { key: string; size?: number; uploaded?: string | null };

function parseStamp(item: BackupItem): number {
  if (item.uploaded) {
    const t = Date.parse(item.uploaded);
    if (Number.isFinite(t)) return t;
  }
  const m = String(item.key).match(/atlas-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})/);
  if (m) {
    const t = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`);
    if (Number.isFinite(t)) return t;
  }
  return 0;
}

function relative(ms: number, now: number): string {
  const diff = Math.max(0, now - ms);
  const min = Math.round(diff / 60000);
  if (min < 1) return 'à l’instant';
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `il y a ${h} h`;
  return `il y a ${Math.round(h / 24)} j`;
}

function formatSize(bytes?: number): string {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} Ko`;
  return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} Mo`;
}

/** Summarizes the R2 listing and separately polled backup-job state. */
export default function BackupStatusStrip({ list, now = Date.now(), status = 'ready', truncated = false, total = list.length, checkedAt = null, cronJob = null, cronStatus = 'loading' }: { list: BackupItem[]; now?: number; status?: 'loading' | 'ready' | 'error'; truncated?: boolean; total?: number; checkedAt?: string | null; cronStatus?: 'loading' | 'ready' | 'error'; cronJob?: { id: string; status: string; queued_at: string | null; started_at: string | null; finished_at: string | null; attempts: number; skipped: boolean | null; snapshot_written: boolean | null; bytes: number | null; changed_tables: number | null; failure_code: string | null; failure_stage?: string | null; failure_reason?: string | null; skip_reason?: 'cooldown' | 'unchanged' | null } | null }) {
  let latest: BackupItem | null = null;
  let latestAt = 0;
  for (const item of list) {
    const at = parseStamp(item);
    if (at > latestAt || (!latest && item.key === 'backups/latest.abk')) { latest = item; latestAt = at; }
  }
  const visibleSnapshots = list.filter((x) => isBackupSnapshotKey(x.key)).length;
  const hasLatestPointer = list.some(item => item.key === 'backups/latest.abk');
  const snapshots = truncated && Number.isSafeInteger(total) && total >= 0
    ? Math.max(visibleSnapshots, total - (hasLatestPointer ? 1 : 0))
    : visibleSnapshots;
  const checkTime = checkedAt ? Date.parse(checkedAt) : 0;
  const hasCheck = Number.isFinite(checkTime) && checkTime > 0;
  const stale = latestAt > 0 && now - latestAt > 36 * 3600 * 1000;
  const tone = status !== 'ready' || !latestAt ? 'bk-dot--idle' : stale ? 'bk-dot--warn' : 'bk-dot--ok';
  return (
    <div className="bk-strip" role="status">
      <div className="bk-stat">
        <span className="bk-stat-label"><span className={`bk-dot ${tone}`} aria-hidden="true" />Dernière sauvegarde</span>
        <strong title={latestAt ? new Date(latestAt).toLocaleString('fr-FR') : undefined}>
          {status === 'loading' ? 'Chargement…' : status === 'error' ? 'Indisponible' : latestAt ? relative(latestAt, now) : list.length ? 'Disponible' : 'Aucune'}
        </strong>
      </div>
      <div className="bk-stat">
        <span className="bk-stat-label">Taille</span>
        <strong>{status === 'ready' ? formatSize(latest?.size) : '—'}</strong>
      </div>
      <div className="bk-stat">
        <span className="bk-stat-label">Points de restauration</span>
        <strong>{status === 'ready' ? snapshots || list.length || 0 : '—'}</strong>
      </div>
      <div className="bk-stat">
        <span className="bk-stat-label">Dernière vérification enregistrée</span>
        <strong title={hasCheck ? new Date(checkTime).toLocaleString('fr-FR') : undefined}>{status === 'ready' && hasCheck ? relative(checkTime, now) : '—'}</strong>
      </div>
      <div className="bk-stat">
        <span className="bk-stat-label">Dernière tâche planifiée</span>
        <strong title={cronJob?.finished_at ? new Date(cronJob.finished_at).toLocaleString('fr-FR') : undefined}>
          {cronStatus === 'loading' ? 'Actualisation…' : cronStatus === 'error' ? 'Indisponible' : !cronJob ? 'Aucune tâche connue' : cronJob.status === 'failed' ? 'Échec' : cronJob.status === 'ok' ? (cronJob.skipped ? 'Terminée sans nouveau fichier' : cronJob.snapshot_written ? 'Snapshot écrit' : 'Terminée · vérifier R2') : cronJob.status === 'running' ? 'En cours' : 'En file'}
        </strong>
        {cronJob && <small>{cronStatus === 'error' ? 'Dernier état connu · ' : ''}{cronJob.id}</small>}
      </div>
      <div className="bk-stat bk-stat--chips">
        <span className="bk-chip">AES-256-GCM</span>
        <span className="bk-chip">Planification externe : 12 h</span>
        <span className="bk-chip">Rétention 7 j</span>
      </div>
      <p className="bk-strip-note">{status === 'loading' ? 'Vérification de la liste des sauvegardes…' : status === 'error' ? 'Liste R2 indisponible ou incomplète : une ancienne liste ne confirme pas l’état actuel.' : !list.length ? 'Aucun snapshot détecté dans la liste complète.' : truncated ? `Liste R2 complète, affichage limité à ${list.length} élément(s) sur ${total}.` : stale ? 'Le dernier fichier date de plus de 36 heures. Une vérification sans changement ne crée pas de nouveau fichier ; vérifiez aussi la planification externe.' : 'Liste accessible. La présence d’un fichier ne vérifie pas sa restauration.'}</p>
      {cronStatus === 'error' && <p className="bk-strip-note" role="alert">Le statut de la tâche planifiée est indisponible. Tout état affiché est historique et ne confirme pas le résultat actuel.</p>}
      {cronJob && cronStatus === 'ready' && <p className="bk-strip-note">Job {cronJob.id} · {cronJob.status} · {cronJob.attempts} tentative(s){cronJob.skip_reason === 'cooldown' ? ' · ignorée par le délai minimal' : cronJob.skip_reason === 'unchanged' ? ' · aucune modification' : ''}{cronJob.snapshot_written ? ` · snapshot écrit${cronJob.bytes ? ` (${formatSize(cronJob.bytes)})` : ''}` : ''}{typeof cronJob.changed_tables === 'number' ? ` · ${cronJob.changed_tables} table(s) modifiée(s)` : ''}{cronJob.failure_code ? ` · code ${cronJob.failure_code}${cronJob.failure_stage ? ` (${cronJob.failure_stage})` : ''}` : ''}{backupFailureReasonLabel(cronJob.failure_reason) ? ` · ${backupFailureReasonLabel(cronJob.failure_reason)}` : ''}</p>}
      {cronJob?.status === 'failed' && cronStatus === 'ready' && <p className="bk-strip-note" role="alert">{translate('La dernière sauvegarde planifiée a échoué. Code : {code}. Vérifiez le diagnostic avant de réessayer.', { code: cronJob.failure_code || 'BACKUP_SCHEDULED_JOB_FAILED' })}</p>}
    </div>
  );
}
