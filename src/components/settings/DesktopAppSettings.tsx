import { useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import Select from '../ui/Select';
import {
  clampOfflineSettings,
  getDesktopSettingsBridge,
  MAX_OFFLINE_LIMIT_MB,
  type DesktopOfflineSettings,
  type DesktopSettingsBridge,
  type DesktopSettingsView,
} from '../../lib/desktopHost';
import {
  refreshOfflineSettingsFromBridge,
  saveOfflineSettings as persistOfflineSettings,
} from '../../lib/offlineMode';
import { useOfflineMode } from '../../lib/useOfflineMode';

const PHASE_LABEL: Record<string, string> = {
  idle: 'Aucune vérification en cours',
  checking: 'Recherche d’une mise à jour…',
  available: 'Mise à jour disponible',
  downloading: 'Téléchargement de la mise à jour…',
  ready: 'Mise à jour prête à installer',
  installing: 'Installation de la mise à jour…',
  up_to_date: 'Atlas Desktop est à jour',
  error: 'La mise à jour a échoué',
};

const fmtBytes = (value: number | null | undefined) => {
  if (value == null) return '—';
  if (value < 1024) return `${value} o`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} Ko`;
  return `${(value / (1024 * 1024)).toFixed(1)} Mo`;
};

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : 'Action indisponible';

const SHELL_PREFS_KEY = 'atlas-shell-preferences-v1';
type ShellNewTab = 'dashboard' | 'products' | 'settings';
type ShellPreferences = {
  compactTabs: boolean;
  wheelCyclesTabs: boolean;
  newTab: ShellNewTab;
};
const DEFAULT_SHELL_PREFS: ShellPreferences = {
  compactTabs: false,
  wheelCyclesTabs: true,
  newTab: 'dashboard',
};

const readShellPreferences = (): ShellPreferences => {
  try {
    const raw = JSON.parse(localStorage.getItem(SHELL_PREFS_KEY) || '{}');
    return {
      compactTabs: raw?.compactTabs === true,
      wheelCyclesTabs: raw?.wheelCyclesTabs !== false,
      newTab: ['dashboard', 'products', 'settings'].includes(raw?.newTab)
        ? raw.newTab
        : DEFAULT_SHELL_PREFS.newTab,
    };
  } catch {
    return DEFAULT_SHELL_PREFS;
  }
};

type OfflineSettings = DesktopOfflineSettings;

const SYNC_LABEL: Record<string, string> = {
  idle: 'En attente de la passerelle de bureau',
  local: 'Enregistré localement (hors application de bureau)',
  syncing: 'Enregistrement auprès de l’application de bureau…',
  synced: 'Synchronisé avec l’application de bureau',
  unsupported: 'Passerelle hors ligne indisponible sur cet hôte',
  error: 'Échec de la synchronisation avec l’application de bureau',
};

/**
 * The single UI for the Wry host's desktop update policy and login-item state.
 * Every action goes through the typed window.atlasDesktop settings bridge;
 * the native shell only navigates here and never duplicates these controls.
 */
export default function DesktopAppSettings() {
  const bridge = getDesktopSettingsBridge();
  const [view, setView] = useState<DesktopSettingsView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [shellPreferences, setShellPreferences] = useState(readShellPreferences);
  const offlineState = useOfflineMode();
  const offlineSettings = offlineState.settings;

  const saveShellPreferences = (next: ShellPreferences) => {
    setShellPreferences(next);
    try {
      localStorage.setItem(SHELL_PREFS_KEY, JSON.stringify(next));
      window.dispatchEvent(new Event('atlas-shell-prefs-changed'));
    } catch {
      setError('Les préférences de la barre n’ont pas pu être enregistrées.');
    }
  };

  const saveOfflineSettings = (next: OfflineSettings) => {
    const clamped = clampOfflineSettings(next);
    setNotice('');
    setError('');
    void persistOfflineSettings(clamped)
      .then(({ syncState }) => {
        if (syncState === 'synced' || syncState === 'local') {
          setNotice('Paramètres hors ligne enregistrés.');
        } else if (syncState === 'unsupported' || syncState === 'error') {
          setError('Les paramètres hors ligne ne sont pas confirmés par l’application de bureau.');
        }
      })
      .catch((cause) => setError(errorText(cause)));
  };

  useEffect(() => {
    // Actively read offlineMode, cacheLimitMb and storageLimitMb from the host.
    void refreshOfflineSettingsFromBridge();
  }, []);

  useEffect(() => {
    if (!bridge) return;
    let disposed = false;
    const refresh = async (initial: boolean) => {
      try {
        const next = await bridge.getDesktopSettings();
        if (!disposed) {
          setView(next);
          if (initial) setError('');
        }
      } catch (cause) {
        if (initial && !disposed) setError(errorText(cause));
      }
    };
    void refresh(true);
    const timer = window.setInterval(() => void refresh(false), 1200);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [bridge]);

  const perform = async (
    key: string,
    action: (host: DesktopSettingsBridge) => Promise<DesktopSettingsView>,
    success: string,
  ) => {
    if (!bridge || busy) return;
    setBusy(key);
    setError('');
    setNotice('');
    try {
      setView(await action(bridge));
      setNotice(success);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };


  const phase = view?.phase || 'idle';
  const percent =
    view?.progressTotal && view.progressTotal > 0
      ? Math.min(100, Math.round(((view.progressReceived || 0) / view.progressTotal) * 100))
      : null;
  const updating = phase === 'checking' || phase === 'downloading' || phase === 'installing';

  return (
    <section
      className="card"
      data-atlas-desktop-settings="true"
      data-atlas-offline-mode={offlineSettings.offlineMode ? 'true' : 'false'}
      aria-labelledby="atlas-desktop-app-settings-title"
      style={{ padding: 16, marginBottom: 16 }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h2 id="atlas-desktop-app-settings-title" style={{ fontSize: 16, margin: 0 }}>
            Application de bureau
          </h2>
          <p style={{ fontSize: 13, color: 'var(--muted)', margin: '4px 0 0', lineHeight: 1.5 }}>
            Mises à jour d’Atlas Desktop, démarrage automatique et préférences de la barre
            native.
          </p>
        </div>
        {view && (
          <span
            className="badge"
            style={{ fontSize: 12, padding: '4px 8px', whiteSpace: 'nowrap' }}
          >
            Version {view.currentVersion} · {view.channel}
          </span>
        )}
      </div>

      {error && (
        <p role="alert" style={{ color: 'var(--ac-danger)', fontSize: 13, margin: '12px 0 0' }}>
          {error}
        </p>
      )}
      {notice && !error && (
        <p role="status" style={{ color: 'var(--muted)', fontSize: 13, margin: '12px 0 0' }}>
          {notice}
        </p>
      )}

      {!bridge ? null : !view ? (
        <p role="status" style={{ color: 'var(--muted)', fontSize: 13, margin: '14px 0 0' }}>
          Chargement des paramètres de l’application…
        </p>
      ) : (
        <>
          <div
            style={{
              marginTop: 14,
              border: '1px solid var(--ac-line)',
              borderRadius: 10,
              background: 'var(--ac-bg)',
              padding: '12px 14px',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <strong style={{ fontSize: 13 }}>{PHASE_LABEL[phase] || phase}</strong>
              <span style={{ color: 'var(--muted)', fontSize: 12 }}>
                {view.canCheck ? 'Vérification disponible' : 'Opération en cours'}
              </span>
            </div>
            {view.availableVersion && phase !== 'up_to_date' && (
              <p style={{ fontSize: 13, color: 'var(--muted)', margin: '8px 0 0' }}>
                Version disponible : <strong style={{ color: 'var(--ac-ink)' }}>{view.availableVersion}</strong>
              </p>
            )}
            {phase === 'downloading' && (
              <div style={{ marginTop: 10 }}>
                <progress
                  max={100}
                  value={percent ?? undefined}
                  style={{ width: '100%', height: 6 }}
                />
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                  {percent != null ? `${percent} %` : 'Téléchargement en cours'}
                  {view.progressReceived != null && view.progressTotal != null
                    ? ` · ${fmtBytes(view.progressReceived)} / ${fmtBytes(view.progressTotal)}`
                    : ''}
                </div>
              </div>
            )}
            {view.message && (
              <p style={{ fontSize: 12, color: 'var(--muted)', margin: '8px 0 0' }}>
                {view.message}
              </p>
            )}
          </div>

          {offlineSettings.offlineMode ? (
            <p role="status" style={{ color: 'var(--muted)', fontSize: 13, margin: '12px 0 0' }}>
              Mode hors ligne actif : la vérification et l’installation des mises à jour cloud sont masquées.
            </p>
          ) : (<div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
            <button
              type="button"
              className="secondary"
              disabled={!view.canCheck || updating || !!busy}
              onClick={() =>
                void perform(
                  'check',
                  (host) => host.checkForUpdate(),
                  'Vérification des mises à jour terminée.',
                )
              }
            >
              <RefreshCw size={14} aria-hidden="true" />
              {busy === 'check' ? 'Vérification…' : 'Vérifier les mises à jour'}
            </button>
            <button
              type="button"
              className="primary"
              disabled={!view.canInstall || updating || !!busy}
              onClick={() =>
                void perform(
                  'install',
                  (host) => host.installUpdate(),
                  'Installation de la mise à jour lancée.',
                )
              }
            >
              <Download size={14} aria-hidden="true" />
              {busy === 'install' ? 'Installation…' : 'Installer la mise à jour'}
            </button>
          </div>)}

          <div style={{ display: 'grid', gap: 10, marginTop: 16 }}>
            <fieldset
              data-atlas-close-to-tray="true"
              style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 8 }}
            >
              <legend style={{ padding: 0, marginBottom: 4 }}>
                <strong style={{ fontSize: 13 }}>À la fermeture</strong>
              </legend>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="radio"
                  name="atlas-close-to-tray"
                  value="tray"
                  checked={view.closeToTray}
                  disabled={!!busy}
                  onChange={() =>
                    void perform(
                      'closeToTray',
                      (host) => host.setCloseToTray(true),
                      'Comportement de fermeture mis à jour.',
                    )
                  }
                />
                <span>Réduire dans la zone de notification</span>
              </label>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="radio"
                  name="atlas-close-to-tray"
                  value="close"
                  checked={!view.closeToTray}
                  disabled={!!busy}
                  onChange={() =>
                    void perform(
                      'closeToTray',
                      (host) => host.setCloseToTray(false),
                      'Comportement de fermeture mis à jour.',
                    )
                  }
                />
                <span>Fermer complètement</span>
              </label>
            </fieldset>

            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 10,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={view.autoDownload}
                disabled={!!busy || offlineSettings.offlineMode}
                onChange={() =>
                  void perform(
                    'autoDownload',
                    (host) => host.setAutoDownload(!view.autoDownload),
                    'Téléchargement automatique mis à jour.',
                  )
                }
              />
              <span>
                <strong>Télécharger automatiquement les mises à jour</strong>
                <span style={{ display: 'block', color: 'var(--muted)', fontSize: 12 }}>
                  Les mises à jour disponibles sont téléchargées en arrière-plan.
                </span>
              </span>
            </label>

            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 10,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={view.autoSilent}
                disabled={!!busy || offlineSettings.offlineMode}
                onChange={() =>
                  void perform(
                    'autoSilent',
                    (host) => host.setAutoSilent(!view.autoSilent),
                    'Installation silencieuse mise à jour.',
                  )
                }
              />
              <span>
                <strong>Installer automatiquement les mises à jour en silence</strong>
                <span style={{ display: 'block', color: 'var(--muted)', fontSize: 12 }}>
                  Active aussi le téléchargement automatique. L’installation reste vérifiée par
                  le mécanisme de mise à jour de l’application.
                </span>
              </span>
            </label>

            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 10,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={view.autostart}
                disabled={!!busy}
                onChange={() =>
                  void perform(
                    'autostart',
                    (host) => host.setAutostart(!view.autostart),
                    'Démarrage automatique mis à jour.',
                  )
                }
              />
              <span>
                <strong>Démarrer Atlas Commerce à l’ouverture de session</strong>
                <span style={{ display: 'block', color: 'var(--muted)', fontSize: 12 }}>
                  État système : {view.autostartState || 'inconnu'}
                </span>
              </span>
            </label>
          </div>

          <div
            style={{
              borderTop: '1px solid var(--ac-line)',
              marginTop: 16,
              paddingTop: 14,
            }}
          >
            <h3 style={{ fontSize: 14, margin: 0 }}>Barre d’onglets et navigation</h3>
            <p style={{ fontSize: 12, color: 'var(--muted)', margin: '4px 0 0', lineHeight: 1.5 }}>
              Personnalisez la barre native du bureau. Ces préférences restent locales à ce
              profil et ne contiennent aucune donnée de session.
            </p>
            <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={shellPreferences.compactTabs}
                  onChange={() =>
                    saveShellPreferences({
                      ...shellPreferences,
                      compactTabs: !shellPreferences.compactTabs,
                    })
                  }
                />
                <span>
                  <strong>Onglets compacts</strong>
                  <span style={{ display: 'block', color: 'var(--muted)', fontSize: 12 }}>
                    Réduit la largeur maximale des onglets pour en garder plus à l’écran.
                  </span>
                </span>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={shellPreferences.wheelCyclesTabs}
                  onChange={() =>
                    saveShellPreferences({
                      ...shellPreferences,
                      wheelCyclesTabs: !shellPreferences.wheelCyclesTabs,
                    })
                  }
                />
                <span>
                  <strong>Changer d’onglet avec la molette ou le geste horizontal</strong>
                  <span style={{ display: 'block', color: 'var(--muted)', fontSize: 12 }}>
                    Un défilement sur la barre native passe à l’onglet précédent ou suivant.
                  </span>
                </span>
              </label>

              <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
                <span>
                  <strong>Nouvel onglet s’ouvre sur</strong>
                </span>
                <Select
                  value={shellPreferences.newTab}
                  onChange={(event) =>
                    saveShellPreferences({
                      ...shellPreferences,
                      newTab: event.target.value as ShellNewTab,
                    })
                  }
                  aria-label="Page d’ouverture d’un nouvel onglet"
                  style={{ maxWidth: 280 }}
                >
                  <option value="dashboard">Tableau de bord</option>
                  <option value="products">Produits</option>
                  <option value="settings">Paramètres de l’application</option>
                </Select>
              </label>
            </div>
          </div>
        </>
      )}

      <div
        style={{
          borderTop: '1px solid var(--ac-line)',
          marginTop: 16,
          paddingTop: 14,
        }}
      >
        <h3 style={{ fontSize: 14, margin: 0 }}>Mode hors ligne et limites de stockage</h3>
        <p style={{ fontSize: 12, color: 'var(--muted)', margin: '4px 0 0', lineHeight: 1.5 }}>
          Ces préférences sont synchronisées avec l’application de bureau si la passerelle est
          disponible, sinon conservées localement à ce profil. En mode hors ligne, les contrôles
          nécessitant le cloud ou la base de données sont masqués.
        </p>
        <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={offlineSettings.offlineMode}
              onChange={() =>
                saveOfflineSettings({ ...offlineSettings, offlineMode: !offlineSettings.offlineMode })
              }
            />
            <span>
              <strong>Mode hors ligne</strong>
              <span style={{ display: 'block', color: 'var(--muted)', fontSize: 12 }}>
                Désactive les contrôles dépendant du cloud ou de la base de données.
              </span>
            </span>
          </label>

          <p
            role="status"
            data-atlas-offline-sync-status={offlineState.syncState}
            style={{ fontSize: 12, color: 'var(--muted)', margin: 0 }}
          >
            Statut de synchronisation : <strong>{SYNC_LABEL[offlineState.syncState] || offlineState.syncState}</strong>
            {offlineState.lastSyncedAt ? ` · ${new Date(offlineState.lastSyncedAt).toLocaleTimeString('fr-FR')}` : ''}
            {offlineState.syncError ? ` · ${offlineState.syncError}` : ''}
          </p>

          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>
              <strong>Limite du cache (Mo)</strong>
            </span>
            <input
              type="number"
              min={0}
              max={MAX_OFFLINE_LIMIT_MB}
              value={offlineSettings.cacheLimitMb}
              onChange={(e) =>
                saveOfflineSettings({
                  ...offlineSettings,
                  cacheLimitMb: clampOfflineSettings({ cacheLimitMb: e.target.value }).cacheLimitMb,
                })
              }
              style={{ maxWidth: 160 }}
            />
          </label>

          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>
              <strong>Limite de stockage (Mo)</strong>
            </span>
            <input
              type="number"
              min={0}
              max={MAX_OFFLINE_LIMIT_MB}
              value={offlineSettings.storageLimitMb}
              onChange={(e) =>
                saveOfflineSettings({
                  ...offlineSettings,
                  storageLimitMb: clampOfflineSettings({ storageLimitMb: e.target.value }).storageLimitMb,
                })
              }
              style={{ maxWidth: 160 }}
            />
          </label>
        </div>
      </div>
    </section>
  );
}
