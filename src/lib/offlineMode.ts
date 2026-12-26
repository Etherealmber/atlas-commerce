/**
 * Strict desktop offline mode.
 *
 * The desktop host owns `offlineMode`, `cacheLimitMb` and `storageLimitMb`
 * through the optional `getOfflineSettings` / `setOfflineSettings` bridge.
 * A localStorage copy is used only when the app runs outside the desktop
 * bridge (normal browser). When offline mode is active on desktop, the web
 * core locks down all remote features: no API/fetch traffic, no sync
 * triggers, no cloud panels and no Atlas Agent.
 *
 * This module never touches credentials, tokens, OTPs or vault keys.
 */
import {
  clampOfflineSettings,
  DEFAULT_OFFLINE_SETTINGS,
  hasDesktopHostBridge,
  type DesktopOfflineSettings,
} from './desktopHost';

export const OFFLINE_SETTINGS_KEY = 'atlas-desktop-offline-settings';
export const OFFLINE_SETTINGS_EVENT = 'atlas-offline-settings-changed';
export const STRICT_OFFLINE_EVENT = 'atlas-strict-offline-changed';
export const OFFLINE_MODE_ERROR_CODE = 'OFFLINE_MODE';

export type OfflineSyncState =
  | 'idle'
  | 'local'
  | 'syncing'
  | 'synced'
  | 'unsupported'
  | 'error';

export type OfflineModeState = {
  settings: DesktopOfflineSettings;
  /** True only on the desktop host when `offlineMode` is enabled. */
  strictOffline: boolean;
  desktop: boolean;
  syncState: OfflineSyncState;
  lastSyncedAt: number | null;
  syncError: string | null;
};

type OfflineBridge = {
  getOfflineSettings?: () => Promise<Partial<DesktopOfflineSettings> | null>;
  setOfflineSettings?: (
    settings: DesktopOfflineSettings,
  ) => Promise<Partial<DesktopOfflineSettings> | null>;
};

const listeners = new Set<() => void>();
let state: OfflineModeState = {
  settings: DEFAULT_OFFLINE_SETTINGS,
  strictOffline: false,
  desktop: false,
  syncState: 'idle',
  lastSyncedAt: null,
  syncError: null,
};
let initialized = false;
let fetchGuardInstalled = false;
let wrappedFetch: typeof fetch | null = null;
let previousFetch: typeof fetch | null = null;

function readDesktopBridge(): OfflineBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { atlasDesktop?: unknown }).atlasDesktop;
  return bridge && typeof bridge === 'object' ? (bridge as OfflineBridge) : null;
}

function isDesktopContext(): boolean {
  return hasDesktopHostBridge();
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Passerelle indisponible';
}

function readLocalSettings(): DesktopOfflineSettings {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_OFFLINE_SETTINGS;
    const raw = localStorage.getItem(OFFLINE_SETTINGS_KEY);
    if (!raw) return DEFAULT_OFFLINE_SETTINGS;
    return clampOfflineSettings(JSON.parse(raw));
  } catch {
    return DEFAULT_OFFLINE_SETTINGS;
  }
}

function writeLocalSettings(settings: DesktopOfflineSettings): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(OFFLINE_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* storage unavailable */
  }
}

function applyRootMarkers(): void {
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.setAttribute('data-atlas-offline-mode', state.strictOffline ? 'true' : 'false');
    root.classList.toggle('atlas-strict-offline', state.strictOffline);
  }
  if (typeof window !== 'undefined') {
    (window as unknown as { __atlasOfflineMode?: boolean }).__atlasOfflineMode = state.strictOffline;
  }
}

function publish(next: Partial<OfflineModeState>): OfflineModeState {
  const previousStrict = state.strictOffline;
  const merged: OfflineModeState = { ...state, ...next };
  merged.strictOffline = merged.desktop && merged.settings.offlineMode === true;
  state = merged;
  applyRootMarkers();
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* listener failure must not break the mode switch */
    }
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent(OFFLINE_SETTINGS_EVENT, { detail: { settings: state.settings, state } }),
      );
      if (previousStrict !== state.strictOffline) {
        window.dispatchEvent(
          new CustomEvent(STRICT_OFFLINE_EVENT, { detail: { strictOffline: state.strictOffline } }),
        );
      }
    } catch {
      /* event dispatch unavailable */
    }
  }
  return state;
}

function installFetchGuard(): void {
  if (fetchGuardInstalled || typeof window === 'undefined') return;
  const original = window.fetch;
  if (typeof original !== 'function') return;
  fetchGuardInstalled = true;
  previousFetch = original;
  const guardedFetch = function guardedFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    if (isStrictOfflineMode()) {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : String((input as Request)?.url || '');
      let blocked = /(?:^|\/)api(?:\/|$)/.test(url);
      if (!blocked && url) {
        try {
          const parsed = new URL(url, window.location.href);
          const isHostPath = parsed.pathname.startsWith('/__atlas/');
          blocked = !isHostPath && parsed.origin !== window.location.origin;
        } catch {
          blocked = true;
        }
      }
      if (blocked) {
        return Promise.reject(
          Object.assign(new Error('Mode hors ligne actif : accès réseau désactivé.'), {
            code: OFFLINE_MODE_ERROR_CODE,
            status: 0,
          }),
        );
      }
    }
    // If another layer replaced fetch after install (tests, polyfills), respect it.
    const current = window.fetch;
    if (typeof current === 'function' && current !== (guardedFetch as unknown as typeof fetch)) {
      return current.call(window, input, init);
    }
    return original.call(window, input, init);
  };
  try {
    window.fetch = guardedFetch as typeof fetch;
    wrappedFetch = window.fetch;
  } catch {
    /* keep the unguarded fetch if the host freezes it */
  }
}

function syncFromStorageEvent(): void {
  if (state.desktop) return;
  const next = clampOfflineSettings({ ...state.settings, ...readLocalSettings() });
  publish({ settings: next, syncState: 'local' });
}

function installListeners(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  window.addEventListener('storage', (event) => {
    if (event.key === OFFLINE_SETTINGS_KEY) syncFromStorageEvent();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshOfflineSettingsFromBridge();
  });
}

/** Read the host-owned settings and mirror them in memory. */
export async function refreshOfflineSettingsFromBridge(): Promise<DesktopOfflineSettings> {
  const desktop = isDesktopContext();
  if (!desktop) {
    const local = readLocalSettings();
    publish({ desktop: false, settings: local, strictOffline: false, syncState: 'local' });
    return local;
  }
  const bridge = readDesktopBridge();
  if (!bridge?.getOfflineSettings) {
    publish({
      desktop: true,
      syncState: 'unsupported',
      syncError: 'Passerelle hors ligne indisponible sur cet hôte.',
    });
    return state.settings;
  }
  publish({ desktop: true, syncState: 'syncing', syncError: null });
  try {
    const remote = await bridge.getOfflineSettings();
    const merged = clampOfflineSettings(remote ? { ...state.settings, ...remote } : state.settings);
    publish({
      desktop: true,
      settings: merged,
      syncState: 'synced',
      lastSyncedAt: Date.now(),
      syncError: null,
    });
    return merged;
  } catch (error) {
    publish({ desktop: true, syncState: 'error', syncError: errorText(error) });
    return state.settings;
  }
}

/**
 * Save settings through the desktop bridge. Outside the desktop bridge only,
 * the safe localStorage fallback is used. On desktop, localStorage is never
 * the source of truth.
 */
export async function saveOfflineSettings(
  next: DesktopOfflineSettings,
): Promise<{ settings: DesktopOfflineSettings; syncState: OfflineSyncState }> {
  const clamped = clampOfflineSettings(next);
  if (!isDesktopContext()) {
    writeLocalSettings(clamped);
    const updated = publish({
      desktop: false,
      settings: clamped,
      strictOffline: false,
      syncState: 'local',
      lastSyncedAt: Date.now(),
      syncError: null,
    });
    return { settings: updated.settings, syncState: updated.syncState };
  }
  publish({ desktop: true, settings: clamped, syncState: 'syncing', syncError: null });
  const bridge = readDesktopBridge();
  if (!bridge?.setOfflineSettings) {
    const updated = publish({
      desktop: true,
      syncState: 'unsupported',
      syncError: 'Passerelle hors ligne indisponible sur cet hôte.',
    });
    return { settings: updated.settings, syncState: updated.syncState };
  }
  try {
    const synced = await bridge.setOfflineSettings(clamped);
    const merged = clampOfflineSettings(synced ? { ...clamped, ...synced } : clamped);
    const updated = publish({
      desktop: true,
      settings: merged,
      syncState: 'synced',
      lastSyncedAt: Date.now(),
      syncError: null,
    });
    return { settings: updated.settings, syncState: updated.syncState };
  } catch (error) {
    const updated = publish({
      desktop: true,
      syncState: 'error',
      syncError: errorText(error),
    });
    return { settings: updated.settings, syncState: updated.syncState };
  }
}

export function getOfflineModeState(): OfflineModeState {
  if (!initialized) installOfflineMode();
  return state;
}

/** True only on the desktop host when strict offline mode is active. */
export function isStrictOfflineMode(): boolean {
  if (!initialized && typeof window !== 'undefined') installOfflineMode();
  return state.strictOffline;
}

export function subscribeOfflineMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Install the offline-mode state, host read and network guard before paint. */
export function installOfflineMode(): void {
  if (initialized) return;
  initialized = true;
  const desktop = isDesktopContext();
  // localStorage is only a fallback outside the desktop bridge.
  const initial = desktop ? DEFAULT_OFFLINE_SETTINGS : readLocalSettings();
  state = {
    settings: initial,
    desktop,
    strictOffline: desktop && initial.offlineMode === true,
    syncState: desktop ? 'idle' : 'local',
    lastSyncedAt: null,
    syncError: null,
  };
  applyRootMarkers();
  installFetchGuard();
  installListeners();
  if (typeof window !== 'undefined') {
    (window as unknown as { __atlasGetOfflineSettings?: () => DesktopOfflineSettings }).__atlasGetOfflineSettings =
      () => state.settings;
  }
  if (desktop) void refreshOfflineSettingsFromBridge();
}

/** Test helper: reset state and listeners without keeping the fetch wrapper. */
export function resetOfflineModeForTests(): void {
  state = {
    settings: DEFAULT_OFFLINE_SETTINGS,
    strictOffline: false,
    desktop: false,
    syncState: 'idle',
    lastSyncedAt: null,
    syncError: null,
  };
  initialized = false;
  if (typeof window !== 'undefined' && wrappedFetch && window.fetch === wrappedFetch && previousFetch) {
    try {
      window.fetch = previousFetch;
    } catch {
      /* ignore */
    }
  }
  fetchGuardInstalled = false;
  wrappedFetch = null;
  previousFetch = null;
  listeners.clear();
  applyRootMarkers();
}
