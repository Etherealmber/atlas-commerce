import { useEffect, useState } from 'react';
import Select from '../ui/Select';
import { getDesktopSettingsBridge } from '../../lib/desktopHost';
import { getTheme, setTheme, type ThemeChoice } from '../../theme';

export const DESKTOP_SETUP_MARKER = 'atlas-desktop-setup-v1';

/** True after the first-run desktop setup has completed on this profile. */
export function isDesktopSetupComplete(): boolean {
  try {
    return Boolean(localStorage.getItem(DESKTOP_SETUP_MARKER));
  } catch {
    // If storage is blocked, do not trap the user in a setup dialog.
    return true;
  }
}

/** The setup flow is desktop-only and must never appear in a normal browser. */
export function shouldShowDesktopFirstRunSetup(): boolean {
  return getDesktopSettingsBridge() !== null && !isDesktopSetupComplete();
}

/**
 * First-run setup for the native desktop host. It is mounted inside the
 * authenticated shell, so it never appears in a browser and never blocks login.
 * Preferences that have a bridge method go through the bridge; the completion
 * marker is a non-secret localStorage flag.
 */
export default function DesktopFirstRunSetup() {
  const bridge = getDesktopSettingsBridge();
  const [open, setOpen] = useState(() => shouldShowDesktopFirstRunSetup());
  const [closeToTray, setCloseToTrayState] = useState(false);
  const [autostart, setAutostart] = useState(true);
  const [initialAutostart, setInitialAutostart] = useState<boolean | null>(null);
  const [theme, setThemeChoice] = useState<ThemeChoice>(() => {
    const current = getTheme();
    return current === 'light' || current === 'dark' ? current : 'system';
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!bridge || !open) return;
    let alive = true;
    void bridge.getDesktopSettings()
      .then((view) => {
        if (!alive) return;
        setCloseToTrayState(Boolean(view.closeToTray));
        setAutostart(Boolean(view.autostart));
        setInitialAutostart(Boolean(view.autostart));
      })
      .catch(() => {
        if (alive) setInitialAutostart(true);
      });
    return () => { alive = false; };
  }, [bridge, open]);

  if (!bridge || !open) return null;

  const complete = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await bridge.setCloseToTray(closeToTray);
      if (initialAutostart === null || autostart !== initialAutostart) {
        await bridge.setAutostart(autostart);
      }
      setTheme(theme);
      localStorage.setItem(
        DESKTOP_SETUP_MARKER,
        JSON.stringify({ version: 1, completed: true, closeToTray, autostart, theme }),
      );
      setOpen(false);
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : 'La configuration n’a pas pu être enregistrée.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="atlas-desktop-setup"
      data-atlas-first-run-setup="true"
      role="presentation"
    >
      <section
        className="modal-card atlas-desktop-setup__card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="atlas-desktop-setup-title"
        style={{
          maxWidth: 480,
          width: 'calc(100vw - 32px)',
          padding: 22,
          background: 'var(--ac-surface, var(--ac-bg))',
          color: 'var(--ac-ink)',
          border: '1px solid var(--ac-line)',
          borderRadius: 16,
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.28)',
        }}
      >
        <h2 id="atlas-desktop-setup-title" style={{ margin: '0 0 6px', fontSize: 19 }}>
          Configuration d’Atlas Desktop
        </h2>
        <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--muted)', lineHeight: 1.5 }}>
          Choisissez le comportement à la fermeture et vos préférences de démarrage.
        </p>

        <fieldset
          data-atlas-first-run-close-to-tray="true"
          style={{ border: 0, padding: 0, margin: '0 0 14px', display: 'grid', gap: 8 }}
        >
          <legend style={{ padding: 0, marginBottom: 4 }}>
            <strong style={{ fontSize: 13 }}>À la fermeture</strong>
          </legend>
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
            <input
              type="radio"
              name="atlas-first-run-close-to-tray"
              checked={closeToTray}
              disabled={busy}
              onChange={() => setCloseToTrayState(true)}
            />
            <span>Réduire dans la zone de notification</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
            <input
              type="radio"
              name="atlas-first-run-close-to-tray"
              checked={!closeToTray}
              disabled={busy}
              onChange={() => setCloseToTrayState(false)}
            />
            <span>Fermer complètement</span>
          </label>
        </fieldset>

        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, marginBottom: 14 }}>
          <input
            type="checkbox"
            checked={autostart}
            disabled={busy}
            onChange={(event) => setAutostart(event.target.checked)}
          />
          <span>Démarrer Atlas Commerce à l’ouverture de session</span>
        </label>

        <label style={{ display: 'grid', gap: 6, fontSize: 13, marginBottom: 18 }}>
          <strong>Thème</strong>
          <Select
            aria-label="Thème d’Atlas Desktop"
            value={theme}
            disabled={busy}
            onChange={(event) => setThemeChoice(event.target.value as ThemeChoice)}
            style={{ maxWidth: 220 }}
          >
            <option value="system">Système</option>
            <option value="light">Clair</option>
            <option value="dark">Sombre</option>
          </Select>
        </label>

        {error && (
          <p role="alert" style={{ color: 'var(--ac-danger)', fontSize: 13, margin: '0 0 12px' }}>
            {error}
          </p>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="primary" disabled={busy} onClick={() => void complete()}>
            {busy ? 'Enregistrement…' : 'Terminer la configuration'}
          </button>
        </div>
      </section>
    </div>
  );
}
