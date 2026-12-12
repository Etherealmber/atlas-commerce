import './backup-panel.css';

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

/** Summarizes the R2 listing and the separately recorded last backup check. */
export default function BackupStatusStrip({ list, now = Date.now(), status = 'ready', checkedAt = null, cronJob = null }: { list: BackupItem[]; now?: number; status?: 'loading' | 'ready' | 'error'; checkedAt?: string | null; cronJob?: { id: string; status: string; queued_at: string | null; started_at: string | null; finished_at: string | null; attempts: number; skipped: boolean | null; snapshot_written: boolean | null; bytes: number | null; changed_tables: number | null; failure_code: string | null } | null }) {
  let latest: BackupItem | null = null;
  let latestAt = 0;
  for (const item of list) {
    const at = parseStamp(item);
    if (at > latestAt || (!latest && item.key === 'backups/latest.abk')) { latest = item; latestAt = at; }
  }
  const snapshots = list.filter((x) => String(x.key || '').startsWith('backups/30m/')).length;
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
          {!cronJob ? 'Statut inconnu' : cronJob.status === 'failed' ? 'Échec' : cronJob.status === 'ok' ? (cronJob.skipped ? 'Terminée sans nouveau fichier' : cronJob.snapshot_written ? 'Snapshot écrit' : 'Terminée · vérifier R2') : cronJob.status === 'running' ? 'En cours' : 'En file'}
        </strong>
        {cronJob && <small>{cronJob.id}</small>}
      </div>
      <div className="bk-stat bk-stat--chips">
        <span className="bk-chip">AES-256-GCM</span>
        <span className="bk-chip">Planification externe : 12 h</span>
        <span className="bk-chip">Rétention 7 j</span>
      </div>
      <p className="bk-strip-note">{status === 'loading' ? 'Vérification de la liste des sauvegardes…' : status === 'error' ? 'Liste indisponible : actualisez pour vérifier les sauvegardes.' : !list.length ? 'Aucune sauvegarde détectée dans cette liste.' : stale ? 'Le dernier fichier date de plus de 36 heures. Une vérification sans changement ne crée pas de nouveau fichier ; vérifiez aussi la planification externe.' : 'Liste accessible. La présence d’un fichier ne vérifie pas sa restauration.'}</p>
      {cronJob && <p className="bk-strip-note">Job {cronJob.id} · {cronJob.status} · {cronJob.attempts} tentative(s){cronJob.skipped ? ' · exécution ignorée (cooldown)' : ''}{cronJob.snapshot_written ? ` · snapshot écrit${cronJob.bytes ? ` (${formatSize(cronJob.bytes)})` : ''}` : ''}{typeof cronJob.changed_tables === 'number' ? ` · ${cronJob.changed_tables} table(s) modifiée(s)` : ''}{cronJob.failure_code ? ` · code ${cronJob.failure_code}` : ''}</p>}
      {cronJob?.status === 'failed' && <p className="bk-strip-note" role="alert">La dernière sauvegarde planifiée a échoué. Vérifiez le stockage avant de réessayer.</p>}
    </div>
  );
}
