// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DesktopAppSettings from '../components/settings/DesktopAppSettings';
import {
  getOfflineModeState,
  installOfflineMode,
  isStrictOfflineMode,
  OFFLINE_SETTINGS_KEY,
  refreshOfflineSettingsFromBridge,
  resetOfflineModeForTests,
  saveOfflineSettings,
} from '../lib/offlineMode';
import { api } from '../api';
import { checkDesktopUpdate, fetchLatestWebCoreRelease } from '../lib/webCoreUpdates';

const view = {
  currentVersion: '0.1.0',
  channel: 'prerelease',
  autostart: true,
  autostartState: 'enabled',
  autoDownload: true,
  autoSilent: false,
  closeToTray: true,
  phase: 'idle',
  availableVersion: null,
  downloadedVersion: null,
  progressReceived: null,
  progressTotal: null,
  message: null,
  canCheck: true,
  canInstall: false,
};

function installBridge(settings = { offlineMode: true, cacheLimitMb: 128, storageLimitMb: 2048 }) {
  const bridge = {
    getCapabilities: vi.fn(async () => ({ status: 'ok' })),
    login: vi.fn(async () => ({ status: 'ok' })),
    verifyOtp: vi.fn(async () => ({ status: 'ok' })),
    getSessionStatus: vi.fn(async () => ({ status: 'ok' })),
    logout: vi.fn(async () => ({ status: 'ok' })),
    getDesktopSettings: vi.fn(async () => view),
    checkForUpdate: vi.fn(async () => view),
    installUpdate: vi.fn(async () => view),
    setAutoDownload: vi.fn(async () => view),
    setAutoSilent: vi.fn(async () => view),
    setAutostart: vi.fn(async () => view),
    setCloseToTray: vi.fn(async () => view),
    getOfflineSettings: vi.fn(async () => settings),
    setOfflineSettings: vi.fn(async (next: typeof settings) => next),
  };
  (window as any).atlasDesktop = bridge;
  return bridge;
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  resetOfflineModeForTests();
  delete (window as any).atlasDesktop;
  document.documentElement.removeAttribute('data-atlas-offline-mode');
  document.documentElement.classList.remove('atlas-strict-offline');
});

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
  resetOfflineModeForTests();
  localStorage.clear();
  delete (window as any).atlasDesktop;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('strict desktop offline mode', () => {
  it('reads the host settings and locks all remote API calls and update checks', async () => {
    const bridge = installBridge();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    installOfflineMode();
    await refreshOfflineSettingsFromBridge();

    const state = getOfflineModeState();
    expect(bridge.getOfflineSettings).toHaveBeenCalled();
    expect(state.strictOffline).toBe(true);
    expect(state.settings).toEqual({ offlineMode: true, cacheLimitMb: 128, storageLimitMb: 2048 });
    expect(isStrictOfflineMode()).toBe(true);
    expect(document.documentElement.getAttribute('data-atlas-offline-mode')).toBe('true');
    expect(document.documentElement.classList.contains('atlas-strict-offline')).toBe(true);

    await expect(api.getProducts()).rejects.toMatchObject({ code: 'OFFLINE_MODE' });
    expect(await checkDesktopUpdate('web-core')).toBeNull();
    expect(await fetchLatestWebCoreRelease()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not treat browser local settings as desktop strict offline mode', async () => {
    localStorage.setItem(OFFLINE_SETTINGS_KEY, JSON.stringify({ offlineMode: true, cacheLimitMb: 10, storageLimitMb: 20 }));
    installOfflineMode();
    expect(isStrictOfflineMode()).toBe(false);
    expect(getOfflineModeState().syncState).toBe('local');
    expect(await saveOfflineSettings({ offlineMode: false, cacheLimitMb: 12, storageLimitMb: 24 })).toEqual({
      settings: { offlineMode: false, cacheLimitMb: 12, storageLimitMb: 24 },
      syncState: 'local',
    });
    expect(JSON.parse(localStorage.getItem(OFFLINE_SETTINGS_KEY) || '{}')).toEqual({
      offlineMode: false,
      cacheLimitMb: 12,
      storageLimitMb: 24,
    });
  });

  it('writes offline settings through the desktop bridge, not localStorage', async () => {
    const bridge = installBridge({ offlineMode: false, cacheLimitMb: 64, storageLimitMb: 512 });
    installOfflineMode();
    await refreshOfflineSettingsFromBridge();

    const result = await saveOfflineSettings({ offlineMode: true, cacheLimitMb: 100, storageLimitMb: 900 });
    expect(bridge.setOfflineSettings).toHaveBeenCalledWith({ offlineMode: true, cacheLimitMb: 100, storageLimitMb: 900 });
    expect(result.syncState).toBe('synced');
    expect(isStrictOfflineMode()).toBe(true);
    expect(localStorage.getItem(OFFLINE_SETTINGS_KEY)).toBeNull();
  });

  it('shows the toggle, limits and sync status and saves through the bridge', async () => {
    const bridge = installBridge({ offlineMode: false, cacheLimitMb: 64, storageLimitMb: 512 });
    installOfflineMode();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(createElement(DesktopAppSettings)));
    await vi.waitFor(() => expect(host!.querySelector('[data-atlas-desktop-settings]')).not.toBeNull());

    const toggle = Array.from(host.querySelectorAll('label'))
      .find((label) => label.textContent?.includes('Mode hors ligne'))!
      .querySelector<HTMLInputElement>('input')!;
    await act(async () => toggle.click());
    await vi.waitFor(() => expect(bridge.setOfflineSettings).toHaveBeenCalledWith({
      offlineMode: true,
      cacheLimitMb: 64,
      storageLimitMb: 512,
    }));
    expect(host.querySelector('[data-atlas-offline-sync-status="synced"]')).not.toBeNull();
    expect(localStorage.getItem(OFFLINE_SETTINGS_KEY)).toBeNull();
  });
});
