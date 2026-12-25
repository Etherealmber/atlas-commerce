// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DesktopWebCoreUpdateSection from '../components/settings/DesktopWebCoreUpdateSection';
import {
  WEB_CORE_RELEASES_API_URL,
  WEB_CORE_WHATS_NEW_URL,
  shortCommitSha,
  webCoreReleaseManifestUrl,
} from '../lib/webCoreReleaseManifest';

const COMMIT = 'd'.repeat(40);

function releaseManifest() {
  return {
    schemaVersion: 1,
    channel: 'release',
    commitSha: COMMIT,
    version: '0.9.8-beta',
    builtAt: '2026-12-25T12:00:00Z',
    downloadUrl: 'https://github.com/Etherealmber/atlas-commerce/releases/download/v0.9.8-beta/web-core-dist.zip',
    sha256: 'e'.repeat(64),
    sizeBytes: 54321,
    whatsNewUrl: WEB_CORE_WHATS_NEW_URL,
    minimumDesktopVersion: null,
    notesSummary: 'Nouvelle interface web-core 0.9.8-beta.',
  };
}

function desktopBridge() {
  const update = {
    web_version: '0.9.7-beta',
    web_commit: 'c'.repeat(40),
    rust_version: '0.4.0',
    channel: 'release',
    active_mirror: 'cdn1.afmarbre.com',
    update_auto_silent: false,
    update_auto_download: true,
    autostart: true,
    web_core_update_available: true,
    full_update_available: false,
    available_version: '0.9.8-beta',
  };
  return {
    getCapabilities: vi.fn(async () => ({ status: 'ok' })),
    login: vi.fn(async () => ({ status: 'ok' })),
    verifyOtp: vi.fn(async () => ({ status: 'ok' })),
    getSessionStatus: vi.fn(async () => ({ status: 'ok', session: { state: 'anonymous' } })),
    logout: vi.fn(async () => ({ status: 'ok' })),
    getUpdateStatus: vi.fn(async () => ({ status: 'ok', update })),
    checkUpdate: vi.fn(async ({ scope }: { scope?: string }) => ({
      status: 'ok',
      update: { ...update, web_core_update_available: scope === 'web-core' },
    })),
    applyUpdate: vi.fn(async () => ({ status: 'ok', update })),
    setUpdateSettings: vi.fn(async () => ({ status: 'ok' })),
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem('stock_auth_token', 'sentinel-token');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  localStorage.clear();
  delete (window as any).atlasDesktop;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DesktopWebCoreUpdateSection web-core channel', () => {
  it('fetches the versioned public manifest without auth and shows web-core version, commit and notes link', async () => {
    const bridge = desktopBridge();
    (window as any).atlasDesktop = bridge;
    const manifestUrl = webCoreReleaseManifestUrl('0.9.8-beta');
    const fetchMock = vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      expect([WEB_CORE_RELEASES_API_URL, manifestUrl]).toContain(url);
      expect(init?.credentials).toBe('omit');
      expect((init?.headers as Record<string, string>)?.Authorization).toBeUndefined();
      expect(JSON.stringify(init ?? {})).not.toContain('sentinel-token');
      if (url === WEB_CORE_RELEASES_API_URL) {
        return new Response(JSON.stringify([
          { tag_name: 'v0.9.8-beta', draft: false, assets: [{ name: 'manifest.json', browser_download_url: manifestUrl }] },
        ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify(releaseManifest()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(createElement(DesktopWebCoreUpdateSection)));
    await vi.waitFor(() => expect(host.textContent).toContain('0.9.8-beta'));
    expect(host.querySelector('[data-web-core-update]')?.textContent).toContain(shortCommitSha(COMMIT));
    expect(host.querySelector('[data-web-core-notes]')?.textContent).toContain('Nouvelle interface web-core');
    const notesLink = host.querySelector<HTMLAnchorElement>('[data-web-core-whats-new]');
    expect(notesLink?.getAttribute('href')).toBe(WEB_CORE_WHATS_NEW_URL);
    expect(host.querySelector('[data-desktop-app-update]')?.textContent).toContain('Application de bureau');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem('stock_auth_token')).toBe('sentinel-token');

    const button = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
      .find((item) => item.textContent?.includes(label))!;
    await act(async () => button('Vérifier web-core').click());
    await vi.waitFor(() => expect(host.querySelector('[role="status"]')?.textContent).toContain('Mise à jour web-core disponible'));
    expect(host.querySelector('[role="status"]')?.textContent).not.toContain('application de bureau');
    expect(bridge.checkUpdate).toHaveBeenCalledWith({ channel: 'release', scope: 'web-core' });

    await act(async () => button('Appliquer web-core').click());
    await vi.waitFor(() => expect(host.querySelector('[role="status"]')?.textContent).toContain('Mise à jour web-core appliquée'));
    expect(host.querySelector('[role="status"]')?.textContent).toContain('L’application de bureau n’est pas modifiée');
    expect(bridge.applyUpdate).toHaveBeenCalledWith({ channel: 'release', scope: 'web-core' });

    await act(async () => button('Vérifier le bureau complet').click());
    await vi.waitFor(() => expect(host.querySelector('[data-desktop-shell-status]')?.textContent).toContain('Aucune mise à jour de l’application de bureau'));
    expect(bridge.checkUpdate).toHaveBeenCalledWith({ channel: 'release', scope: 'full' });
    expect(host.querySelector('[data-web-core-status]')?.textContent).toContain('Mise à jour web-core');
  });

  it('keeps the web-core card usable when the public manifest cannot be fetched', async () => {
    const bridge = desktopBridge();
    (window as any).atlasDesktop = bridge;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('offline', { status: 503 })));

    await act(async () => root.render(createElement(DesktopWebCoreUpdateSection)));
    await vi.waitFor(() => expect(host.textContent).toContain('indisponible'));
    expect(host.querySelector('[data-web-core-update]')?.textContent).toContain('0.9.7-beta');
    expect(host.querySelector('[data-web-core-whats-new]')).toBeNull();
    expect(bridge.getUpdateStatus).toHaveBeenCalled();
  });
});
