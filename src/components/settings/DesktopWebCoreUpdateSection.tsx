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
  const [status, setStatus] = useState<WebCoreUpdateStatus | null>(null);
  const [release, setRelease] = useState<WebCoreReleaseManifest | null>(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [channel, setChannel] = useState<DesktopReleaseChannel>('release');

  const load = useCallback(async () => {
    if (!isDesktopUpdatesAvailable()) return;
    setLoading(true);
    const [nextStatus, latestRelease] = await Promise.all([
      getWebCoreUpdateStatus(),
      fetchLatestWebCoreRelease(),
    ]);
    setStatus(nextStatus);
    setRelease(latestRelease);
    if (nextStatus?.channel) setChannel(nextStatus.channel);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (!isDesktopUpdatesAvailable()) return null;

  const webCoreAvailable = !!status?.webCoreUpdateAvailable || (
    !!release && !!status?.webVersion && (
      release.version !== status.webVersion
      || (!!status.webCommit && release.commitSha !== status.webCommit)
    )
  );
  const webCoreAvailableVersion = status?.availableVersion || release?.version || '';

  const check = async (scope: 'web-core' | 'full') => {
    setChecking(true);
    setMessage('');
    if (scope === 'web-core') {
      const latest = await fetchLatestWebCoreRelease();
      if (latest) setRelease(latest);
    }
    const next = await checkDesktopUpdate(scope, channel);
    if (next) {
      setStatus(next);
      if (scope === 'web-core' && (next.webCoreUpdateAvailable || webCoreAvailable)) {
        const version = next.availableVersion || release?.version || '';
        setMessage(version ? `Mise à jour web-core disponible : ${version}` : 'Mise à jour web-core disponible.');
      } else if (scope === 'full' && next.fullUpdateAvailable) {
        setMessage(next.availableVersion ? `Mise à jour de l’application de bureau disponible : ${next.availableVersion}` : 'Mise à jour de l’application de bureau disponible.');
      } else {
        setMessage(scope === 'web-core'
          ? 'Aucune mise à jour web-core disponible pour ce canal.'
          : 'Aucune mise à jour de l’application de bureau disponible pour ce canal.');
      }
    } else {
      setMessage('Vérification indisponible sur cet hôte.');
    }
    setChecking(false);
  };

  const apply = async (scope: 'web-core' | 'full') => {
    setApplying(true);
    setMessage('');
    const next = await applyDesktopUpdate(scope, channel);
    if (next) {
      setStatus(next);
      setMessage(scope === 'web-core'
        ? 'Mise à jour web-core appliquée. L’application de bureau n’est pas modifiée.'
        : 'Mise à jour de l’application de bureau demandée.');
    } else {
      setMessage('Mise à jour indisponible sur cet hôte.');
    }
    setApplying(false);
  };

  const saveSettings = async (patch: { update_auto_silent?: boolean; update_auto_download?: boolean; autostart?: boolean }) => {
    setSaving(true);
    setMessage('');
    const ok = await saveDesktopUpdateSettings(patch);
    setStatus((prev) => (prev ? {
      ...prev,
      ...(patch.update_auto_silent !== undefined ? { updateAutoSilent: patch.update_auto_silent } : {}),
      ...(patch.update_auto_download !== undefined ? { updateAutoDownload: patch.update_auto_download } : {}),
      ...(patch.autostart !== undefined ? { autostart: patch.autostart } : {}),
    } : prev));
    setMessage(ok ? 'Préférences de mise à jour enregistrées.' : 'Préférences non enregistrées sur cet hôte.');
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
          <button type="button" className="secondary" disabled={checking} onClick={() => void check('web-core')}>
            Vérifier web-core
          </button>
          <button type="button" disabled={applying || !webCoreAvailable} onClick={() => void apply('web-core')}>
            Appliquer web-core
          </button>
        </div>
      </section>

      <section data-desktop-app-update style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--line)' }}>
        <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>Application de bureau (Atlas Desktop)</h3>
        <div style={{ display: 'grid', gap: 6, fontSize: 13 }}>
          <div><span style={{ color: 'var(--muted)' }}>Version Rust : </span><strong>{status?.rustVersion || '—'}</strong></div>
          <div><span style={{ color: 'var(--muted)' }}>Miroir actif : </span><strong>{status?.activeMirror || 'cdn1.afmarbre.com'}</strong></div>
          <div><span style={{ color: 'var(--muted)' }}>Mise à jour de l’application de bureau : </span><strong>{status?.fullUpdateAvailable ? (status.availableVersion || 'disponible') : 'à jour'}</strong></div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
          <button type="button" className="secondary" disabled={checking} onClick={() => void check('full')}>
            Vérifier le bureau complet
          </button>
          <button type="button" className="secondary" disabled={applying || !status?.fullUpdateAvailable} onClick={() => void apply('full')}>
            Mettre à jour le bureau
          </button>
        </div>
      </section>

      <div className="form-row" style={{ maxWidth: 220, marginTop: 14 }}>
        <label>Canal des mises à jour</label>
        <Select value={channel} onChange={(event) => setChannel(event.target.value === 'prerelease' ? 'prerelease' : 'release')}>
          <option value="release">release</option>
          <option value="prerelease">prerelease</option>
        </Select>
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
      {message && <p role="status" style={{ marginTop: 10, fontSize: 13 }}>{message}</p>}
    </div>
  );
}
