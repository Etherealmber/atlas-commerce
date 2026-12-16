import { useState } from 'react';
import { Clipboard, RefreshCw } from 'lucide-react';
import type { BackupRunHistoryRow } from '../../api';
import { isBackupSnapshotKey } from '../../../shared/backupKeys';
import { safeBackupFailureDetail, safeBackupFailureReason, type BackupFailureDetail } from '../../../shared/backupDiagnostics';
import { backupFailureReasonLabel } from '../../lib/backupFailureReason';
import './backup-panel.css';

type BackupItem = { key: string; size?: number; uploaded?: string | null };
type CronJob = {
  id: string;
  status: string;
  queued_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  attempts: number;
  skipped: boolean | null;
  snapshot_written: boolean | null;
  bytes: number | null;
  changed_tables: number | null;
  failure_code: string | null;
  failure_stage: string | null;
  failure_reason: string | null;
  failure_detail?: BackupFailureDetail | null;
  skip_reason: 'cooldown' | 'unchanged' | null;
};

type Props = {
  cronJob: CronJob | null;
  cronStatus: 'loading' | 'ready' | 'error';
  history: BackupRunHistoryRow[];
  historyStatus: 'loading' | 'ready' | 'error';
  historyTruncated: boolean;
  r2Items: BackupItem[];
  r2Status: 'loading' | 'ready' | 'error';
  r2Truncated: boolean;
  r2Total: number;
  onRefresh: () => void;
};

function formatTime(value?: string | null): string {
  if (!value) return '—';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString('fr-FR') : value;
}

function formatSize(value?: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—';
  if (value < 1024) return `${value} o`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1).replace('.', ',')} Ko`;
  return `${(value / (1024 * 1024)).toFixed(2).replace('.', ',')} Mo`;
}

function yesNo(value: boolean | null | undefined): string {
  return value === true ? 'Oui' : value === false ? 'Non' : 'Inconnu / en attente';
}

function outcomeLabel(value: BackupRunHistoryRow['outcome']): string {
  if (value === 'created') return 'Créée';
  if (value === 'unchanged') return 'Inchangée';
  if (value === 'cooldown') return 'Ignorée · délai minimal';
  if (value === 'failed') return 'Échec';
  return 'Inconnu';
}

export default function BackupDiagnosticsPanel({ cronJob, cronStatus, history, historyStatus, historyTruncated, r2Items, r2Status, r2Truncated, r2Total, onRefresh }: Props) {
  const [copyMessage, setCopyMessage] = useState('');
  const latestPointer = r2Status === 'ready' ? r2Items.find(item => item.key === 'backups/latest.abk') || null : null;
  const recentR2 = r2Status === 'ready' ? r2Items.filter(item => isBackupSnapshotKey(item.key)).slice(0, 5) : [];
  const recentHistory = historyStatus === 'ready' ? history.slice(0, 10) : [];
  const diagnostic = {
    generated_at: new Date().toISOString(),
    cron_status: cronStatus,
    cron_job: cronJob ? {
      id: cronJob.id,
      status: cronJob.status,
      queued_at: cronJob.queued_at,
      started_at: cronJob.started_at,
      finished_at: cronJob.finished_at,
      attempts: cronJob.attempts,
      skipped: cronJob.skipped,
      snapshot_written: cronJob.snapshot_written,
      bytes: cronJob.bytes,
      changed_tables: cronJob.changed_tables,
      failure_code: cronJob.failure_code,
      failure_stage: cronJob.failure_stage,
      failure_reason: safeBackupFailureReason(cronJob.failure_reason),
      failure_detail: safeBackupFailureDetail(cronJob.failure_detail),
      skip_reason: cronJob.skip_reason,
    } : null,
    history: {
      status: historyStatus,
      truncated: historyStatus === 'ready' ? historyTruncated : null,
      limit: 50,
      // Do not serialize an unavailable/loading history as an empty one. `[]`
      // means the request succeeded and found no rows; `null` means unknown.
      runs: historyStatus === 'ready' ? recentHistory : null,
    },
    r2: {
      listing_status: r2Status,
      truncated: r2Status === 'ready' ? r2Truncated : null,
      total: r2Status === 'ready' ? r2Total : null,
      latest_pointer: r2Status === 'ready' ? latestPointer : null,
      recent_snapshots: r2Status === 'ready' ? recentR2 : null,
    },
  };

  const copyDiagnostic = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable');
      await navigator.clipboard.writeText(JSON.stringify(diagnostic, null, 2));
      setCopyMessage('Diagnostic copié. Vous pouvez le coller ici ; il ne contient ni secret ni contenu de sauvegarde.');
    } catch {
      setCopyMessage('Copie automatique indisponible : ouvrez « Afficher le JSON » puis copiez le texte.');
    }
  };

  return (
    <section className="bk-diagnostics" aria-labelledby="bk-diagnostics-title">
      <header className="bk-diagnostics__head">
        <div>
          <p className="bk-diagnostics__eyebrow">LECTURE SEULE · DONNÉES ASSAINIES</p>
          <h3 id="bk-diagnostics-title">Détails de la tâche, de l’historique et de R2</h3>
          <p>Ces informations permettent de vérifier si une demande acceptée a abouti. Aucun secret ni contenu de sauvegarde n’est affiché.</p>
        </div>
        <div className="bk-diagnostics__actions">
          <button type="button" className="secondary" disabled={r2Status === 'loading' || historyStatus === 'loading'} onClick={onRefresh}>
            <RefreshCw size={15} /> Actualiser
          </button>
          <button type="button" className="secondary" onClick={() => void copyDiagnostic()}>
            <Clipboard size={15} /> Copier le diagnostic
          </button>
        </div>
      </header>

      <section className="bk-diagnostics__section" aria-labelledby="bk-cron-detail-title">
        <h4 id="bk-cron-detail-title">Tâche cron la plus récente</h4>
        {cronStatus === 'error' && <p className="bk-msg" role="alert">Le statut actuel de la tâche n’a pas pu être vérifié. Les détails ci-dessous, s’ils existent, sont le dernier état connu et peuvent être périmés.</p>}
        {cronStatus === 'loading' && cronJob && <p className="bk-msg" role="status">Actualisation du statut ; le dernier état connu reste affiché en attendant.</p>}
        {!cronJob ? (
          <p className="bk-msg">{cronStatus === 'loading' ? 'Vérification du statut…' : cronStatus === 'error' ? 'Statut inconnu ou indisponible.' : 'Aucune tâche planifiée enregistrée.'} Une réponse « 202 Accepted » seule ne confirme pas la fin de la sauvegarde.</p>
        ) : (
          <dl className="bk-diagnostics__job-grid">
            <div><dt>Job ID</dt><dd><code>{cronJob.id}</code></dd></div>
            <div><dt>État terminal / courant</dt><dd><code>{cronStatus === 'error' ? 'dernier état connu · ' : ''}{cronJob.status}</code></dd></div>
            <div><dt>Tentatives</dt><dd>{cronJob.attempts}</dd></div>
            <div><dt>Ignorée / sans changement</dt><dd>{yesNo(cronJob.skipped)}{cronJob.skip_reason ? ` · ${cronJob.skip_reason}` : ''}</dd></div>
            <div><dt>Snapshot écrit</dt><dd>{yesNo(cronJob.snapshot_written)}</dd></div>
            <div><dt>Octets rapportés</dt><dd>{formatSize(cronJob.bytes)}</dd></div>
            <div><dt>Tables modifiées</dt><dd>{cronJob.changed_tables ?? '—'}</dd></div>
            <div><dt>Code d’échec assaini</dt><dd><code>{cronJob.failure_code || '—'}</code></dd></div>
            <div><dt>Étape</dt><dd><code>{cronJob.failure_stage || '—'}</code></dd></div>
            <div><dt>Cause assainie</dt><dd>{backupFailureReasonLabel(safeBackupFailureReason(cronJob.failure_reason)) || '—'}</dd></div>
            <div><dt>Détail de lecture assaini</dt><dd>{(() => {
              const detail = safeBackupFailureDetail(cronJob.failure_detail);
              return detail ? <code>{detail.operation} · {detail.table || 'snapshot'} · {detail.database_error_code}</code> : '—';
            })()}</dd></div>
            <div><dt>Mis en file</dt><dd>{formatTime(cronJob.queued_at)}</dd></div>
            <div><dt>Démarré</dt><dd>{formatTime(cronJob.started_at)}</dd></div>
            <div><dt>Terminé</dt><dd>{formatTime(cronJob.finished_at)}</dd></div>
          </dl>
        )}
      </section>

      <section className="bk-diagnostics__section" aria-labelledby="bk-history-title">
        <div className="bk-diagnostics__section-head">
          <div>
            <h4 id="bk-history-title">Historique D1 · 10 dernières exécutions</h4>
            <p>Historique opérationnel limité aux 90 derniers jours. Il ne contient ni clé R2 ni message d’erreur brut.</p>
          </div>
          <span className="bk-diagnostics__count">{historyStatus === 'ready' ? `${history.length} entrée(s) chargée(s)${historyTruncated ? ' · historique tronqué à 50' : ''}` : historyStatus === 'loading' ? 'Chargement…' : 'Indisponible'}</span>
        </div>
        {historyStatus === 'error' ? (
          <p className="bk-msg" role="alert">Historique indisponible. Vérifiez l’accès propriétaire et que la migration de l’historique est appliquée.</p>
        ) : historyStatus === 'loading' ? (
          <p className="bk-msg" role="status">Chargement de l’historique des sauvegardes…</p>
        ) : history.length === 0 ? (
          <p className="bk-msg">Aucune exécution enregistrée. Cela ne prouve pas qu’une demande en file ait été traitée.</p>
        ) : (
          <div className="bk-diagnostics__table-wrap">
            <table className="bk-diagnostics__table">
              <thead><tr><th>Fin</th><th>Source</th><th>Résultat</th><th>Diagnostic assaini</th><th>Tables</th><th>Taille</th></tr></thead>
              <tbody>{history.slice(0, 10).map((row, index) => (
                <tr key={`${row.finished_at || 'unknown'}-${index}`}>
                  <td>{formatTime(row.finished_at)}</td>
                  <td>{row.source === 'scheduled' ? 'Planifiée' : row.source === 'synchronous' ? 'Manuelle' : 'Inconnue'}</td>
                  <td><code>{outcomeLabel(row.outcome)}</code></td>
                  <td><code>{row.failure_code ? `${row.failure_code}${row.failure_stage ? ` · ${row.failure_stage}` : ''}` : row.skip_reason || '—'}</code></td>
                  <td>{row.changed_tables ?? '—'}</td>
                  <td>{formatSize(row.bytes)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>

      <section className="bk-diagnostics__section" aria-labelledby="bk-r2-evidence-title">
        <div className="bk-diagnostics__section-head">
          <div>
            <h4 id="bk-r2-evidence-title">Preuves R2 · objets visibles</h4>
            <p>Snapshots restaurables du nouveau préfixe et archives historiques 30m, plus le pointeur latest ; le contenu chiffré n’est pas lu.</p>
          </div>
          <span className="bk-diagnostics__count">{r2Status === 'ready' ? `${r2Items.length} objet(s) chargé(s)${r2Truncated ? ` sur ${r2Total}` : ''}` : r2Status === 'loading' ? 'Actualisation…' : 'Liste indisponible'}</span>
        </div>
        {r2Status === 'error' ? (
          <p className="bk-msg" role="alert">La liste R2 n’a pas pu être lue. Le contenu et les clés ne sont pas récupérés par ce diagnostic.</p>
        ) : r2Status === 'loading' ? (
          <p className="bk-msg" role="status">Lecture de la liste R2…</p>
        ) : r2Items.length === 0 ? (
          <p className="bk-msg">Aucun objet correspondant au pointeur latest ou aux snapshots visibles n’a été trouvé.</p>
        ) : (
          <div className="bk-diagnostics__table-wrap">
            <table className="bk-diagnostics__table">
              <thead><tr><th>Clé R2</th><th>Dernière modification</th><th>Taille</th></tr></thead>
              <tbody>{r2Items.slice(0, 6).map(item => (
                <tr key={item.key}>
                  <td><code>{item.key}</code></td>
                  <td>{formatTime(item.uploaded)}</td>
                  <td>{formatSize(item.size)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {r2Status === 'ready' && r2Truncated && <p className="bk-diagnostics__note">Liste complète lue, mais la réponse est limitée à {r2Items.length} objets sur {r2Total} ; le tableau ci-dessus n’en montre que six au maximum. La liste de restauration est donc tronquée et ne prouve pas la réussite d’une tâche.</p>}
        {latestPointer && <p className="bk-diagnostics__note">Pointeur latest présent · téléversé {formatTime(latestPointer.uploaded)} · {formatSize(latestPointer.size)}.</p>}
        {r2Status === 'ready' && !latestPointer && <p className="bk-diagnostics__note">Aucun pointeur <code>backups/latest.abk</code> n’est présent dans la liste actuelle.</p>}
      </section>

      {copyMessage && <p className="bk-diagnostics__copy-status" role="status">{copyMessage}</p>}
      <details className="bk-diagnostics__export">
        <summary>Afficher le JSON assaini à partager</summary>
        <pre>{JSON.stringify(diagnostic, null, 2)}</pre>
      </details>
    </section>
  );
}
