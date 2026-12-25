// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import FocusSidebar from '../components/FocusSidebar';
import DesktopAppSettings from '../components/settings/DesktopAppSettings';
import DesktopFirstRunSetup, { DESKTOP_SETUP_MARKER, shouldShowDesktopFirstRunSetup } from '../components/settings/DesktopFirstRunSetup';
import Settings from '../pages/Settings';
import {
  applyDesktopHostMarkers,
  getDesktopSettingsBridge,
  hasDesktopHostBridge,
  isDesktopHostAvailable,
  isNativeShellMode,
  type DesktopSettingsView,
} from '../lib/desktopHost';

vi.mock('../fingerprint', () => ({
  getCachedFingerprint: async () => 'test-device',
  getDeviceLabel: () => 'test-device',
  getDeviceMeta: () => ({}),
  isWebAuthnAvailable: () => false,
  registerWebAuthn: vi.fn(),
  removePasskeyLocally: vi.fn(),
  setStoredBiometricCredentialId: vi.fn(),
}));
vi.mock('../pages/Dashboard', () => ({ default: () => null }));
vi.mock('../pages/Products', () => ({ default: () => null }));
vi.mock('../pages/Quotes', () => ({ default: () => null }));
vi.mock('../pages/ProductHistory', () => ({ default: () => null }));
vi.mock('../components/AtlasAgent', () => ({ default: () => null }));
vi.mock('../components/WhatsNewModal', () => ({ default: () => null }));
vi.mock('motion/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('motion/react')>();
  const components = new Map<string, any>();
  const motion = new Proxy({}, {
    get: (_target, tag: string) => {
      if (!components.has(tag)) {
        components.set(tag, ({ children, initial, animate, transition, ...props }: any) =>
          createElement(tag, props, children));
      }
      return components.get(tag);
    },
  });
  return { ...actual, motion };
});

const baseView: DesktopSettingsView = {
  currentVersion: '0.9.7',
  channel: 'stable',
  autostart: true,
  autostartState: 'enabled',
  autoDownload: true,
  autoSilent: true,
  closeToTray: true,
  phase: 'up_to_date',
  availableVersion: null,
  downloadedVersion: null,
  progressReceived: null,
  progressTotal: null,
  message: null,
  canCheck: true,
  canInstall: true,
};

function installSettingsBridge(view: DesktopSettingsView = baseView) {
  const bridge = {
    getDesktopSettings: vi.fn(async () => view),
    checkForUpdate: vi.fn(async () => view),
    installUpdate: vi.fn(async () => view),
    setAutoDownload: vi.fn(async () => view),
    setAutoSilent: vi.fn(async () => view),
    setAutostart: vi.fn(async (autostart: boolean) => ({ ...view, autostart })),
    setCloseToTray: vi.fn(async (closeToTray: boolean) => ({ ...view, closeToTray })),
  };
  (window as any).atlasDesktop = bridge;
  return bridge;
}

function SettingsLocationProbe() {
  const location = useLocation();
  return createElement('output', { 'data-testid': 'settings-location' }, `${location.pathname}${location.search}`);
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem('stock_auth_token', 'test-token');
  localStorage.setItem('stock_role', 'owner');
  localStorage.setItem('stock_auth_user', 'owner');
  localStorage.setItem('atlas_welcome_completed', 'true');
  localStorage.setItem('atlas-whats-new-modal-seen', '0.9.4');
  localStorage.setItem('atlas-whats-new-seen', '0.9.4');
  localStorage.setItem(DESKTOP_SETUP_MARKER, '1');
  delete (window as any).atlasDesktop;
  delete (window as any).__atlasDesktopHost;
  document.documentElement.classList.remove('atlas-native-shell');
  document.documentElement.removeAttribute('data-atlas-native-shell');
  host = document.createElement('div');
  host.id = 'root';
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  await vi.dynamicImportSettled();
  host.remove();
  localStorage.clear();
  delete (window as any).atlasDesktop;
  delete (window as any).__atlasDesktopHost;
  document.documentElement.classList.remove('atlas-native-shell');
  document.documentElement.removeAttribute('data-atlas-native-shell');
  window.history.replaceState({}, '', '/');
  vi.unstubAllGlobals();
});

describe('desktop host adapter', () => {
  it('returns false/null in a normal browser', () => {
    expect(hasDesktopHostBridge()).toBe(false);
    expect(getDesktopSettingsBridge()).toBeNull();
    expect(isDesktopHostAvailable()).toBe(false);
    expect(isNativeShellMode()).toBe(false);
  });

  it('makes the new host marker authoritative and falls back to the legacy class', () => {
    document.documentElement.classList.add('atlas-native-shell');
    expect(isNativeShellMode()).toBe(true);

    (window as any).__atlasDesktopHost = { nativeShell: false };
    expect(isNativeShellMode()).toBe(false);
    expect(applyDesktopHostMarkers()).toBe(false);
    expect(document.documentElement.classList.contains('atlas-native-shell')).toBe(false);
    expect(document.documentElement.hasAttribute('data-atlas-native-shell')).toBe(false);

    (window as any).__atlasDesktopHost = { nativeShell: true };
    expect(applyDesktopHostMarkers()).toBe(true);
    expect(document.documentElement.classList.contains('atlas-native-shell')).toBe(true);
    expect(document.documentElement.getAttribute('data-atlas-native-shell')).toBe('true');
  });
});

describe('desktop Application de bureau tab', () => {
  it('appears only with the desktop bridge and stays separate from the admin CDN updater', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/settings?tab=profile'] },
        createElement(FocusSidebar, { authenticated: true }), createElement(SettingsLocationProbe)));
    });
    expect(host.textContent).not.toContain('Application de bureau');

    await act(async () => { root.unmount(); });
    root = createRoot(host);
    localStorage.setItem('stock_role', 'user');
    installSettingsBridge();
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/settings?tab=desktop'] },
        createElement(FocusSidebar, { authenticated: true }), createElement(SettingsLocationProbe)));
    });
    const desktopButton = Array.from(host.querySelectorAll<HTMLButtonElement>('button.atlas-focus-nav-item'))
      .find((button) => button.textContent?.includes('Application de bureau'));
    expect(desktopButton).toBeTruthy();
    expect(host.querySelector('[data-testid="settings-location"]')?.textContent).toBe('/settings?tab=desktop');
    expect(host.textContent).not.toContain('Mise à jour app');

    await act(async () => { root.unmount(); });
    root = createRoot(host);
    localStorage.setItem('stock_role', 'owner');
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/settings?tab=desktop'] },
        createElement(FocusSidebar, { authenticated: true })));
    });
    expect(host.textContent).toContain('Application de bureau');
    expect(host.textContent).toContain('Mise à jour app');
  });

  it('renders the desktop panel at /settings?tab=desktop only when the bridge exists', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })));
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/settings?tab=desktop'] }, createElement(Settings)));
    });
    expect(host.querySelector('[data-atlas-settings-panel="desktop"]')).toBeNull();
    expect(host.querySelector('[data-atlas-desktop-settings]')).toBeNull();

    await act(async () => { root.unmount(); });
    root = createRoot(host);
    installSettingsBridge();
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/settings?tab=desktop'] }, createElement(Settings)));
    });
    await vi.waitFor(() => expect(host.querySelector('[data-atlas-desktop-settings]')).not.toBeNull());
    expect(host.querySelector('[data-atlas-settings-panel="desktop"]')).not.toBeNull();
    expect(host.textContent).toContain('Application de bureau');
    expect(host.textContent).not.toContain('Mise à jour application Android');
  });

  it('keeps DesktopAppSettings out of the admin app-update tab', async () => {
    installSettingsBridge();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'test' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/settings?tab=app'] }, createElement(Settings)));
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(host.querySelector('[data-atlas-desktop-settings]')).toBeNull();
    expect(host.textContent).not.toContain('Vérifier les mises à jour');
  });
});

describe('DesktopAppSettings controls', () => {
  it('uses only the desktop bridge and stores shell preferences with the change event', async () => {
    const bridge = installSettingsBridge();
    const fetchMock = vi.fn(() => { throw new Error('CDN fetch must not run'); });
    vi.stubGlobal('fetch', fetchMock);
    const prefEvents: Event[] = [];
    const onPrefs = (event: Event) => prefEvents.push(event);
    window.addEventListener('atlas-shell-prefs-changed', onPrefs);

    await act(async () => { root.render(createElement(DesktopAppSettings)); });
    await vi.waitFor(() => expect(host.textContent).toContain('Atlas Desktop est à jour'));
    expect(bridge.getDesktopSettings).toHaveBeenCalled();

    const button = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
      .find((item) => item.textContent?.includes(label))!;
    await act(async () => { button('Vérifier les mises à jour').click(); });
    expect(bridge.checkForUpdate).toHaveBeenCalledTimes(1);
    await act(async () => { button('Installer la mise à jour').click(); });
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1);

    const checkbox = (label: string) => {
      const field = Array.from(host.querySelectorAll('label'))
        .find((item) => item.textContent?.includes(label))!.querySelector<HTMLInputElement>('input')!;
      return field;
    };
    await act(async () => { checkbox('Télécharger automatiquement').click(); });
    expect(bridge.setAutoDownload).toHaveBeenCalledWith(false);
    await act(async () => { checkbox('Installer automatiquement').click(); });
    expect(bridge.setAutoSilent).toHaveBeenCalledWith(false);
    await act(async () => { checkbox('Démarrer Atlas Commerce').click(); });
    expect(bridge.setAutostart).toHaveBeenCalledWith(false);

    const closeToTray = (label: string) => Array.from(host.querySelectorAll<HTMLLabelElement>('label'))
      .find((item) => item.textContent?.includes(label))!.querySelector<HTMLInputElement>('input')!;
    await act(async () => { closeToTray('Fermer complètement').click(); });
    expect(bridge.setCloseToTray).toHaveBeenCalledWith(false);
    expect(closeToTray('Fermer complètement').checked).toBe(true);
    await act(async () => { closeToTray('Réduire dans la zone de notification').click(); });
    expect(bridge.setCloseToTray).toHaveBeenLastCalledWith(true);

    await act(async () => { checkbox('Onglets compacts').click(); });
    expect(JSON.parse(localStorage.getItem('atlas-shell-preferences-v1') || '{}')).toEqual({
      compactTabs: true,
      wheelCyclesTabs: true,
      newTab: 'dashboard',
    });
    expect(prefEvents.length).toBe(1);

    const select = host.querySelector('select[aria-label="Page d’ouverture d’un nouvel onglet"]') as unknown as {
      value: string;
      dispatchEvent: (event: Event) => boolean;
    };
    await act(async () => {
      select.value = 'products';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(JSON.parse(localStorage.getItem('atlas-shell-preferences-v1') || '{}')).toEqual({
      compactTabs: true,
      wheelCyclesTabs: true,
      newTab: 'products',
    });
    expect(prefEvents.length).toBe(2);
    expect(localStorage.getItem('stock_auth_token')).toBe('test-token');
    expect(fetchMock).not.toHaveBeenCalled();
    window.removeEventListener('atlas-shell-prefs-changed', onPrefs);
  });
});

describe('floating desktop dock visibility', () => {
  it('keeps the floating dock visible in browser, macOS fallback and native-shell mode', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })));
    window.history.replaceState({}, '', '/dashboard?mode=pc');

    // Normal browser
    await act(async () => { root.render(createElement(App)); });
    await vi.waitFor(() => expect(host.querySelector('main.content')).not.toBeNull());
    expect(host.querySelector('.ac-desktop-dock')).not.toBeNull();
    expect(host.querySelector('.ac-desktop-top-row')).not.toBeNull();

    // macOS / non-native fallback
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    (window as any).atlasDesktop = {};
    (window as any).__atlasDesktopHost = { nativeShell: false };
    applyDesktopHostMarkers();
    await act(async () => { root.render(createElement(App)); });
    await vi.waitFor(() => expect(host.querySelector('main.content')).not.toBeNull());
    expect(host.querySelector('.ac-desktop-dock')).not.toBeNull();

    // Native-shell mode
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    (window as any).__atlasDesktopHost = { nativeShell: true };
    applyDesktopHostMarkers();
    await act(async () => { root.render(createElement(App)); });
    await vi.waitFor(() => expect(host.querySelector('main.content')).not.toBeNull());
    expect(host.querySelector('.ac-desktop-dock')).not.toBeNull();
    expect(host.querySelector('.ac-desktop-top-row')).not.toBeNull();

    // Desktop settings tab still works through the full desktop bridge only.
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    installSettingsBridge();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })));
    window.history.replaceState({}, '', '/settings?tab=desktop&mode=pc');
    await act(async () => { root.render(createElement(App)); });
    await vi.waitFor(() => expect(host.querySelector('.settings-surface')).not.toBeNull());
    await vi.waitFor(() => expect(host.querySelector('[data-atlas-desktop-settings]')).not.toBeNull());
    expect(host.querySelector('[data-atlas-settings-panel="desktop"]')).not.toBeNull();
    expect(host.querySelector('.ac-desktop-dock')).not.toBeNull();
    expect(host.textContent).toContain('Application de bureau');
  });

  it('shows the first-run setup only with the desktop bridge and no setup marker', async () => {
    localStorage.removeItem(DESKTOP_SETUP_MARKER);
    expect(shouldShowDesktopFirstRunSetup()).toBe(false);
    await act(async () => { root.render(createElement(DesktopFirstRunSetup)); });
    expect(host.querySelector('[data-atlas-first-run-setup]')).toBeNull();

    const bridge = installSettingsBridge();
    expect(shouldShowDesktopFirstRunSetup()).toBe(true);
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await act(async () => { root.render(createElement(DesktopFirstRunSetup)); });
    await vi.waitFor(() => expect(host.querySelector('[data-atlas-first-run-setup]')).not.toBeNull());
    expect(host.textContent).toContain('À la fermeture');
    expect(host.textContent).toContain('Réduire dans la zone de notification');
    expect(host.textContent).toContain('Fermer complètement');

    const radio = (label: string) => Array.from(host.querySelectorAll<HTMLLabelElement>('label'))
      .find((item) => item.textContent?.includes(label))!.querySelector<HTMLInputElement>('input')!;
    await act(async () => { radio('Fermer complètement').click(); });
    const autostart = Array.from(host.querySelectorAll<HTMLLabelElement>('label'))
      .find((item) => item.textContent?.includes('Démarrer Atlas Commerce'))!.querySelector<HTMLInputElement>('input')!;
    await act(async () => { autostart.click(); });
    const theme = host.querySelector('select[aria-label="Thème d’Atlas Desktop"]') as unknown as {
      value: string;
      dispatchEvent: (event: Event) => boolean;
    };
    await act(async () => {
      theme.value = 'dark';
      theme.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const finish = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
      .find((item) => item.textContent?.includes('Terminer la configuration'))!;
    await act(async () => { finish.click(); });
    await vi.waitFor(() => expect(host.querySelector('[data-atlas-first-run-setup]')).toBeNull());
    expect(bridge.setCloseToTray).toHaveBeenCalledWith(false);
    expect(bridge.setAutostart).toHaveBeenCalledWith(false);
    expect(localStorage.getItem(DESKTOP_SETUP_MARKER)).not.toBeNull();
    expect(localStorage.getItem('atlas-theme')).toBe('dark');
    expect(shouldShowDesktopFirstRunSetup()).toBe(false);
  });
});
