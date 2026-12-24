// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyDesktopSession, clearToken } from '../auth';
import { api } from '../api';
import { invalidateGetCache } from '../lib/perf';
import { getWebCoreUpdateStatus, applyDesktopUpdate, checkDesktopUpdate, saveDesktopUpdateSettings, isDesktopUpdatesAvailable } from '../lib/webCoreUpdates';
import { isOnline } from '../lib/networkStatus';
import { resetNetworkStatusForTests } from '../lib/networkStatus';

function bridge(overrides: Record<string, unknown> = {}) {
  return {
    getCapabilities: vi.fn(async () => ({ status: 'ok' })),
    getSessionStatus: vi.fn(async () => ({ status: 'ok', session: { state: 'anonymous' } })),
    login: vi.fn(async () => ({ status: 'ok' })),
    verifyOtp: vi.fn(async () => ({ status: 'ok' })),
    logout: vi.fn(async () => ({ status: 'ok' })),
    ...overrides,
  };
}

describe('desktop web-core updates', () => {
  beforeEach(() => {
    localStorage.clear();
    resetNetworkStatusForTests();
    clearToken();
    delete (window as any).atlasDesktop;
    Object.defineProperty(window, 'onLine', { configurable: true, value: true });
  });

  afterEach(() => {
    delete (window as any).atlasDesktop;
    clearToken();
    resetNetworkStatusForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is a clean no-op in a plain browser', async () => {
    expect(isDesktopUpdatesAvailable()).toBe(false);
    expect(await getWebCoreUpdateStatus()).toBeNull();
    expect(await checkDesktopUpdate('web-core')).toBeNull();
    expect(await applyDesktopUpdate('full')).toBeNull();
    expect(await saveDesktopUpdateSettings({ autostart: true })).toBe(false);
  });

  it('reads active web-core version, channel, mirror source and settings from the host', async () => {
    (window as any).atlasDesktop = bridge({
      getUpdateStatus: vi.fn(async () => ({
        status: 'ok',
        update: {
          web_version: '0.9.7', rust_version: '0.4.0', channel: 'prerelease',
          active_mirror: 'cdn1.afmarbre.com', update_auto_silent: true,
          update_auto_download: false, autostart: true,
          web_core_update_available: true, available_version: '0.9.8-beta.1',
        },
      })),
      setUpdateSettings: vi.fn(async () => ({ status: 'ok' })),
    });
    const status = await getWebCoreUpdateStatus();
    expect(status).toMatchObject({
      supported: true, webVersion: '0.9.7', rustVersion: '0.4.0', channel: 'prerelease',
      activeMirror: 'cdn1.afmarbre.com', updateAutoSilent: true,
      updateAutoDownload: false, autostart: true, webCoreUpdateAvailable: true,
      availableVersion: '0.9.8-beta.1',
    });
    expect(await saveDesktopUpdateSettings({ autostart: false })).toBe(true);
  });

  it('saves update settings through POST /__atlas/settings when only apiRequest exists', async () => {
    const apiRequest = vi.fn(async () => ({ status: 204 }));
    (window as any).atlasDesktop = bridge({ apiRequest });
    expect(await saveDesktopUpdateSettings({ update_auto_download: true })).toBe(true);
    expect(apiRequest).toHaveBeenCalledWith(expect.objectContaining({
      path: '/__atlas/settings', method: 'POST',
      body: JSON.stringify({ update_auto_download: true }),
    }));
  });

  it('handles empty/204 apiRequest bodies without treating them as errors', async () => {
    const apiRequest = vi.fn(async () => ({ status: 204 }));
    (window as any).atlasDesktop = bridge({ apiRequest });
    applyDesktopSession({ state: 'authenticated', username: 'owner', role: 'owner' });
    invalidateGetCache();
    const result = await api.getMe();
    expect(result).toEqual({});
    expect(apiRequest).toHaveBeenCalledTimes(1);
  });

  it('emits offline on proxy transport failure and recovers online on the next success', async () => {
    let fail = true;
    const apiRequest = vi.fn(async () => {
      if (fail) throw new Error('proxy down');
      return { status: 204 };
    });
    (window as any).atlasDesktop = bridge({ apiRequest });
    applyDesktopSession({ state: 'authenticated', username: 'owner', role: 'owner' });
    const events: string[] = [];
    window.addEventListener('offline', () => events.push('offline'));
    window.addEventListener('online', () => events.push('online'));
    await expect(api.selfLogout()).rejects.toThrow(/Pas de connexion/);
    expect(isOnline()).toBe(false);
    fail = false;
    await expect(api.selfLogout()).resolves.toEqual({});
    expect(isOnline()).toBe(true);
    expect(events).toEqual(['offline', 'online']);
    expect((window as any).atlasDesktop.getSessionStatus).toBeDefined();
  });
});
