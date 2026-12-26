/**
 * Typed adapter for the desktop host injected by the Wry/Atlas shell.
 *
 * The desktop host can inject:
 *   - `window.atlasDesktop` (IPC bridge; optional desktop settings methods)
 *   - `window.__atlasDesktopHost = { nativeShell: true }` when the native Rust
 *     shell owns the native top bar. The web floating dock stays visible below
 *     it, so native-shell mode must not hide `.ac-desktop-dock`.
 *
 * This module is browser-safe: every helper returns false/null when the host is
 * absent. It never stores credentials, tokens or vault keys.
 */

export type DesktopSettingsView = {
  currentVersion: string;
  channel: string;
  autostart: boolean;
  autostartState: string;
  autoDownload: boolean;
  autoSilent: boolean;
  closeToTray: boolean;
  phase:
    | 'idle'
    | 'checking'
    | 'available'
    | 'downloading'
    | 'ready'
    | 'installing'
    | 'up_to_date'
    | 'error'
    | string;
  availableVersion: string | null;
  downloadedVersion: string | null;
  progressReceived: number | null;
  progressTotal: number | null;
  message: string | null;
  canCheck: boolean;
  canInstall: boolean;
};

export type DesktopOfflineSettings = {
  offlineMode: boolean;
  cacheLimitMb: number;
  storageLimitMb: number;
};

export const DEFAULT_OFFLINE_SETTINGS: DesktopOfflineSettings = {
  offlineMode: false,
  cacheLimitMb: 256,
  storageLimitMb: 1024,
};

/** Upper bound for the MB limits (1 TiB) — prevents absurd values reaching the host. */
export const MAX_OFFLINE_LIMIT_MB = 1_048_576;

function clampLimitMb(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_OFFLINE_LIMIT_MB, Math.max(0, Math.round(n)));
}

/** Strict, browser-safe clamping for `atlas-desktop-offline-settings`. */
export function clampOfflineSettings(value: unknown): DesktopOfflineSettings {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    offlineMode: raw.offlineMode === true,
    cacheLimitMb: clampLimitMb(raw.cacheLimitMb, DEFAULT_OFFLINE_SETTINGS.cacheLimitMb),
    storageLimitMb: clampLimitMb(raw.storageLimitMb, DEFAULT_OFFLINE_SETTINGS.storageLimitMb),
  };
}

export type DesktopSettingsBridge = {
  getDesktopSettings: () => Promise<DesktopSettingsView>;
  checkForUpdate: () => Promise<DesktopSettingsView>;
  installUpdate: () => Promise<DesktopSettingsView>;
  setAutoDownload: (enabled: boolean) => Promise<DesktopSettingsView>;
  setAutoSilent: (enabled: boolean) => Promise<DesktopSettingsView>;
  setAutostart: (enabled: boolean) => Promise<DesktopSettingsView>;
  setCloseToTray: (enabled: boolean) => Promise<DesktopSettingsView>;
  /** Optional offline/cache/storage sync; falls back to localStorage when absent. */
  getOfflineSettings?: () => Promise<Partial<DesktopOfflineSettings> | null>;
  setOfflineSettings?: (settings: DesktopOfflineSettings) => Promise<Partial<DesktopOfflineSettings> | null>;
};

export type DesktopHostMarker = {
  nativeShell?: boolean;
};

type DesktopSettingsMethod = keyof DesktopSettingsBridge;

const SETTINGS_METHODS: DesktopSettingsMethod[] = [
  'getDesktopSettings',
  'checkForUpdate',
  'installUpdate',
  'setAutoDownload',
  'setAutoSilent',
  'setAutostart',
  'setCloseToTray',
];

function readAtlasDesktop(): Record<string, unknown> | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { atlasDesktop?: unknown }).atlasDesktop;
  return bridge && typeof bridge === 'object' ? (bridge as Record<string, unknown>) : null;
}

/** True when the desktop WebView injected any `window.atlasDesktop` bridge. */
export function hasDesktopHostBridge(): boolean {
  return readAtlasDesktop() !== null;
}

/** Return the desktop settings bridge only when all host settings methods exist. */
export function getDesktopSettingsBridge(): DesktopSettingsBridge | null {
  const bridge = readAtlasDesktop();
  if (!bridge) return null;
  if (!SETTINGS_METHODS.every((method) => typeof bridge[method] === 'function')) return null;
  return bridge as unknown as DesktopSettingsBridge;
}

/** True when the desktop settings bridge is available. */
export function isDesktopHostAvailable(): boolean {
  return getDesktopSettingsBridge() !== null;
}

/** Read the injected desktop host marker, if present. */
export function getDesktopHostMarker(): DesktopHostMarker | null {
  if (typeof window === 'undefined') return null;
  const marker = (window as unknown as { __atlasDesktopHost?: unknown }).__atlasDesktopHost;
  return marker && typeof marker === 'object' ? (marker as DesktopHostMarker) : null;
}

/**
 * New host marker is authoritative. When `__atlasDesktopHost.nativeShell` is a
 * boolean, use it directly. Only when the marker is absent, fall back to the
 * legacy `atlas-native-shell` root class while the desktop side transitions.
 */
export function isNativeShellMode(): boolean {
  const marker = getDesktopHostMarker();
  if (marker && typeof marker.nativeShell === 'boolean') return marker.nativeShell;
  if (typeof document === 'undefined') return false;
  const root = document.documentElement;
  return root.classList.contains('atlas-native-shell') || root.getAttribute('data-atlas-native-shell') === 'true';
}

/**
 * Set the root shell markers before React paints to avoid a dock flash.
 * Returns the resolved native-shell mode.
 */
export function applyDesktopHostMarkers(): boolean {
  const nativeShell = isNativeShellMode();
  if (typeof document === 'undefined') return nativeShell;
  const root = document.documentElement;
  if (nativeShell) {
    root.classList.add('atlas-native-shell');
    root.setAttribute('data-atlas-native-shell', 'true');
  } else {
    root.classList.remove('atlas-native-shell');
    root.removeAttribute('data-atlas-native-shell');
  }
  return nativeShell;
}
