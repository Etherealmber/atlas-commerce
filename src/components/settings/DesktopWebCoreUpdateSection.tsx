import { useCallback, useEffect, useState } from 'react';
import {
  applyDesktopUpdate,
  checkDesktopUpdate,
  getWebCoreUpdateStatus,
  isDesktopUpdatesAvailable,
  saveDesktopUpdateSettings,
  type WebCoreUpdateStatus,
} from '../../lib/webCoreUpdates';
import type { DesktopReleaseChannel } from '../../lib/desktopBridge';
import Select from '../ui/Select';

/**
 * Desktop-only update card. Shows the active web-core version, channel and
 * mirror source from the native host, plus web-core-only vs full desktop
 * update actions and autostart/update preferences. Renders nothing in a plain
 * browser.
 */
export default function DesktopWebCoreUpdateSection() {
  const [status, setStatus] = useState<WebCoreUpdateStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [channel, setChannel] = useState<DesktopReleaseChannel>('release');

  const load = useCallback(async () => {
    if (!isDesktopUpdatesAvailable()) return;
    setLoading(true);
    const next = await getWebCoreUpdateStatus();
    setStatus(next);
    if (next?.channel) setChannel(next.channel);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (!isDesktopUpdatesAvailable()) return null;

  const check = async (scope: 'web-core' | 'full') => {
    setChecking(true);
    setMessage('');
    const next = await checkDesktopUpdate(scope, channel);
    if (next) {
      setStatus(next);
      if (scope === 'web-core' && next.webCoreUpdateAvailable) {
        setMessage(next.availableVersion ? `Mise à jour web-core disponible : ${next.availableVersion}` : 'Mise à jour web-core disponible.');
      } else if (scope === 'full' && next.fullUpdateAvailable) {
        setMessage(next.availableVersion ? `Mise à jour complète disponible : ${next.availableVersion}` : 'Mise à jour complète disponible.');
      } else {
        setMessage('Aucune mise à jour disponible pour ce canal.');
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
      setMessage(scope === 'web-core' ? 'Mise à jour web-core appliquée.' : 'Mise à jour complète demandée.');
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
      <h2 style={{ fontSize: 16, marginTop: 0 }}>Mise à jour Atlas Desktop</h2>
      <p style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.5, marginTop: 4 }}>
        Version web-core active, canal et miroir. Les jetons de session restent dans le coffre du système.
      </p>
      <div style={{ display: 'grid', gap: 6, marginTop: 10, fontSize: 13 }}>
        <div><span style={{ color: 'var(--muted)' }}>Version web-core : </span><strong>{loading ? '…' : (status?.webVersion || 'inconnue')}</strong></div>
        <div><span style={{ color: 'var(--muted)' }}>Version Rust : </span><strong>{status?.rustVersion || '—'}</strong></div>
        <div><span style={{ color: 'var(--muted)' }}>Miroir actif : </span><strong>{status?.activeMirror || 'cdn1.afmarbre.com'}</strong></div>
        <div><span style={{ color: 'var(--muted)' }}>Mise à jour web-core : </span><strong>{status?.webCoreUpdateAvailable ? (status.availableVersion || 'disponible') : 'à jour'}</strong></div>
        <div><span style={{ color: 'var(--muted)' }}>Mise à jour complète : </span><strong>{status?.fullUpdateAvailable ? (status.availableVersion || 'disponible') : 'à jour'}</strong></div>
      </div>
      <div className="form-row" style={{ maxWidth: 220, marginTop: 10 }}>
        <label>Canal</label>
        <Select value={channel} onChange={(event) => setChannel(event.target.value === 'prerelease' ? 'prerelease' : 'release')}>
          <option value="release">release</option>
          <option value="prerelease">prerelease</option>
        </Select>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
        <button type="button" className="secondary" disabled={checking} onClick={() => void check('web-core')}>
          Vérifier web-core
        </button>
        <button type="button" className="secondary" disabled={checking} onClick={() => void check('full')}>
          Vérifier le bureau complet
        </button>
        <button type="button" disabled={applying || !status?.webCoreUpdateAvailable} onClick={() => void apply('web-core')}>
          Appliquer web-core
        </button>
        <button type="button" className="secondary" disabled={applying || !status?.fullUpdateAvailable} onClick={() => void apply('full')}>
          Mettre à jour le bureau
        </button>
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
