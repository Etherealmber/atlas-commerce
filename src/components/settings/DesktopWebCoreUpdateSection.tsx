import { useCallback, useEffect, useState } from 'react';
import {
  applyDesktopUpdate,
  checkDesktopUpdate,
  fetchLatestWebCoreRelease,
  getWebCoreUpdateStatus,
  isDesktopUpdatesAvailable,
  saveDesktopUpdateSettings,
  type WebCoreUpdateStatus,
} from '../../lib/webCoreUpdates';
import { shortCommitSha, type WebCoreReleaseManifest } from '../../lib/webCoreReleaseManifest';
import type { DesktopReleaseChannel } from '../../lib/desktopBridge';
import { useStrictOfflineMode } from '../../lib/useOfflineMode';
import Select from '../ui/Select';

const fmtDate = (iso: string | null | undefined): string => {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
};

/**
 * Desktop-only update card. Web-core interface updates are shown separately
 * from full Atlas Desktop application updates. The stable web-core manifest is
 * public and fetched without any token, cookie or localStorage credential.
 */
export default function DesktopWebCoreUpdateSection() {
  const strictOffline = useStrictOfflineMode();
  const [status, setStatus] = useState<WebCoreUpdateStatus | null>(null);
  const [release, setRelease] = useState<WebCoreReleaseManifest | null>(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [webMessage, setWebMessage] = useState('');
  const [shellMessage, setShellMessage] = useState('');
  const [channel, setChannel] = useState<DesktopReleaseChannel>('release');

  const load = useCallback(async () => {
    if (!isDesktopUpdatesAvailable() || strictOffline) return;
    setLoading(true);
    const [nextStatus, latestRelease] = await Promise.all([
      getWebCoreUpdateStatus(),
      fetchLatestWebCoreRelease({ channel }),
    ]);
    setStatus(nextStatus);
    setRelease(latestRelease);
    if (nextStatus?.channel && nextStatus.channel !== channel) setChannel(nextStatus.channel);
    setLoading(false);
  }, [channel, strictOffline]);

  useEffect(() => { void load(); }, [load]);

  if (!isDesktopUpdatesAvailable()) return null;
  if (strictOffline) {
    return (
      <div className="card" style={{ marginBottom: 16, padding: 16 }} data-desktop-updates data-desktop-updates-offline="true">
        <h2 style={{ fontSize: 16, marginTop: 0 }}>Mise à jour web-core</h2>
        <p role="status" style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.5, marginTop: 4 }}>
          Mode hors ligne actif : la vérification et l’installation des mises à jour sont désactivées.
        </p>
      </div>
    );
  }

  const webCoreAvailable = !!status?.webCoreUpdateAvailable || (
    !!release && !!status?.webVersion && (
      release.version !== status.webVersion
      || (!!status.webCommit && release.commitSha !== status.webCommit)
    )
  );
  const webCoreAvailableVersion = status?.availableVersion || release?.version || '';

  const check = async (scope: 'web-core' | 'full') => {
    setChecking(true);
    if (scope === 'web-core') setWebMessage('');
    else setShellMessage('');
    const next = await checkDesktopUpdate(scope, channel);
    if (scope === 'web-core') {
      const latest = await fetchLatestWebCoreRelease({ channel });
      if (latest) setRelease(latest);
      if (next) {
        setStatus(next);
        const available = latest ?? release;
        const hasUpdate = next.webCoreUpdateAvailable || webCoreAvailable || (
          !!latest && !!status?.webVersion && (
            latest.version !== status.webVersion || (!!status.webCommit && latest.commitSha !== status.webCommit)
          )
        );
        const version = next.availableVersion || available?.version || '';
        setWebMessage(hasUpdate
          ? (version ? `Mise à jour web-core disponible : ${version}` : 'Mise à jour web-core disponible.')
          : 'Aucune mise à jour web-core disponible pour ce canal.');
      } else {
        setWebMessage('Vérification web-core indisponible sur cet hôte.');
      }
    } else if (next) {
      setStatus(next);
      if (next.fullUpdateAvailable) {
        setShellMessage(next.availableVersion ? `Mise à jour de l’application de bureau disponible : ${next.availableVersion}` : 'Mise à jour de l’application de bureau disponible.');
      } else {
        setShellMessage('Aucune mise à jour de l’application de bureau disponible pour ce canal.');
      }
    } else {
      setShellMessage('Vérification de l’application de bureau indisponible sur cet hôte.');
    }
    setChecking(false);
  };

  const apply = async (scope: 'web-core' | 'full') => {
    setApplying(true);
    if (scope === 'web-core') setWebMessage('');
    else setShellMessage('');
    const next = await applyDesktopUpdate(scope, channel);
    if (scope === 'web-core') {
      if (next) {
        setStatus(next);
        setWebMessage('Mise à jour web-core appliquée. L’application de bureau n’est pas modifiée.');
      } else {
        setWebMessage('Mise à jour web-core indisponible sur cet hôte.');
      }
    } else if (next) {
      setStatus(next);
      setShellMessage('Mise à jour de l’application de bureau demandée.');
    } else {
      setShellMessage('Mise à jour de l’application de bureau indisponible sur cet hôte.');
    }
    setApplying(false);
  };

  const saveSettings = async (patch: { update_auto_silent?: boolean; update_auto_download?: boolean; autostart?: boolean }) => {
    setSaving(true);
    setWebMessage('');
    setShellMessage('');
    const ok = await saveDesktopUpdateSettings(patch);
    setStatus((prev) => (prev ? {
      ...prev,
      ...(patch.update_auto_silent !== undefined ? { updateAutoSilent: patch.update_auto_silent } : {}),
      ...(patch.update_auto_download !== undefined ? { updateAutoDownload: patch.update_auto_download } : {}),
      ...(patch.autostart !== undefined ? { autostart: patch.autostart } : {}),
    } : prev));
    setShellMessage(ok ? 'Préférences de mise à jour enregistrées.' : 'Préférences non enregistrées sur cet hôte.');
    setSaving(false);
  };

  return (
    <div className="card" style={{ marginBottom: 16, padding: 16 }} data-desktop-updates>
      <h2 style={{ fontSize: 16, marginTop: 0 }}>Mise à jour web-core</h2>
      <p style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.5, marginTop: 4 }}>
        L’interface web (web-core) et l’application de bureau Atlas Desktop sont mises à jour séparément.
        Les jetons de session restent dans le coffre du système.
      </p>

      <section data-web-core-update style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--line)' }}>
        <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>Interface web (web-core)</h3>
        <div style={{ display: 'grid', gap: 6, fontSize: 13 }}>
          <div><span style={{ color: 'var(--muted)' }}>Version web-core active : </span><strong>{loading ? '…' : (status?.webVersion || 'inconnue')}</strong></div>
          <div><span style={{ color: 'var(--muted)' }}>Dernière version web-core publiée : </span><strong>{release?.version || (loading ? '…' : 'indisponible')}</strong></div>
          <div><span style={{ color: 'var(--muted)' }}>Commit web-core publié : </span><strong>{release ? shortCommitSha(release.commitSha) : '—'}</strong></div>
          <div><span style={{ color: 'var(--muted)' }}>Publiée le : </span><strong>{release ? fmtDate(release.builtAt) : '—'}</strong></div>
          <div><span style={{ color: 'var(--muted)' }}>Mise à jour web-core : </span><strong>{webCoreAvailable ? (webCoreAvailableVersion || 'disponible') : 'à jour'}</strong></div>
          {release?.notesSummary && (
            <p style={{ margin: '4px 0 0', color: 'var(--muted)', lineHeight: 1.45 }} data-web-core-notes>
              {release.notesSummary}
            </p>
          )}
        </div>
        {release && (
          <p style={{ margin: '8px 0 0', fontSize: 13 }}>
            <a href={release.whatsNewUrl} target="_blank" rel="noreferrer noopener" data-web-core-whats-new>
              Nouveautés web-core
            </a>
          </p>
        )}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
          <button type="button" className="secondary" data-web-core-check disabled={checking} onClick={() => void check('web-core')}>
            Vérifier web-core
          </button>
          <button type="button" data-web-core-apply disabled={applying || !webCoreAvailable} onClick={() => void apply('web-core')}>
            Appliquer web-core
          </button>
        </div>
        {webMessage && <p role="status" data-web-core-status style={{ marginTop: 10, fontSize: 13 }}>{webMessage}</p>}
      </section>

      <section data-desktop-app-update style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--line)' }}>
        <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>Application de bureau (Atlas Desktop)</h3>
        <div style={{ display: 'grid', gap: 6, fontSize: 13 }}>
          <div><span style={{ color: 'var(--muted)' }}>Version Rust : </span><strong>{status?.rustVersion || '—'}</strong></div>
          <div><span style={{ color: 'var(--muted)' }}>Miroir actif : </span><strong>{status?.activeMirror || 'cdn1.afmarbre.com'}</strong></div>
          <div><span style={{ color: 'var(--muted)' }}>Mise à jour de l’application de bureau : </span><strong>{status?.fullUpdateAvailable ? (status.availableVersion || 'disponible') : 'à jour'}</strong></div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
          <button type="button" className="secondary" data-desktop-shell-check disabled={checking} onClick={() => void check('full')}>
            Vérifier le bureau complet
          </button>
          <button type="button" className="secondary" data-desktop-shell-apply disabled={applying || !status?.fullUpdateAvailable} onClick={() => void apply('full')}>
            Mettre à jour le bureau
          </button>
        </div>
        {shellMessage && <p role="status" data-desktop-shell-status style={{ marginTop: 10, fontSize: 13 }}>{shellMessage}</p>}
      </section>

      <div className="form-row" style={{ maxWidth: 220, marginTop: 14 }}>
        <label>Canal des mises à jour</label>
        <Select value={channel} onChange={(event) => setChannel(event.target.value === 'prerelease' ? 'prerelease' : 'release')}>
          <option value="release">release</option>
          <option value="prerelease">prerelease</option>
        </Select>
        <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--muted)' }}>
          release lit les versions publiques normales ; prerelease inclut aussi les préversions publiques.
        </p>
      </div>
      <div style={{ display: 'grid', gap: 6, marginTop: 12, fontSize: 13 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={!!status?.updateAutoSilent} disabled={saving} onChange={(event) => void saveSettings({ update_auto_silent: event.target.checked })} />
          Installer les mises à jour silencieusement
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={!!status?.updateAutoDownload} disabled={saving} onChange={(event) => void saveSettings({ update_auto_download: event.target.checked })} />
          Télécharger les mises à jour automatiquement
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={!!status?.autostart} disabled={saving} onChange={(event) => void saveSettings({ autostart: event.target.checked })} />
          Lancer Atlas au démarrage
        </label>
      </div>
    </div>
  );
}
