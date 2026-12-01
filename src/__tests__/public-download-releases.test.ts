// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import Download from '../pages/Download';
import Desktop from '../pages/Desktop';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); vi.unstubAllGlobals(); });

async function render(component: typeof Download) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  await act(async () => { root.render(createElement(MemoryRouter, { children: createElement(component) })); await new Promise(resolve => setTimeout(resolve, 20)); });
}

it('uses the Android manifest download without contacting the fallback CDN', async () => {
  const fetchMock = vi.fn(async (url: string) => ({ ok: true, json: async () => url.includes('android-update') ? { manifest: { apkUrl: 'https://example.com/atlas.apk', versionName: '1.2' } } : [] }));
  vi.stubGlobal('fetch', fetchMock);
  await render(Download);
  expect(host.querySelector<HTMLAnchorElement>('.dl-cta-main')?.href).toBe('https://example.com/atlas.apk');
  expect(fetchMock.mock.calls.some(([url]) => new URL(url, 'https://atlas.test').hostname === 'cdn1.afmarbre.com')).toBe(false);
});

it('does not show a perpetual loading state when the selected desktop platform has no asset', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [{ tag_name: 'v1', assets: [] }] })));
  await render(Desktop);
  expect(host.querySelector('.dl-hero .dl-cta-wait')?.textContent).toContain('Aucun binaire');
  expect(host.querySelectorAll('.dl-stat strong')[1].textContent).toBe('—');
  expect(host.querySelector('.dl-release-date')?.textContent).toBe('Date de publication indisponible');
});


it('offers the Android versions link and does not invent a release date when offline', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
  await render(Download);
  expect(host.querySelector('.dl-hero .dl-cta-wait')?.textContent).toContain('Manifeste injoignable');
  expect(host.querySelector<HTMLAnchorElement>('.dl-hero a[href="#versions"]')).not.toBeNull();
  expect(host.querySelectorAll('.dl-stat strong')[2].textContent).toBe('—');
});

it('filters desktop release assets without losing the official download links', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [{ tag_name: 'v2', assets: [
    { name: 'atlas-setup.exe', browser_download_url: 'https://example.com/atlas-setup.exe' },
    { name: 'atlas.dmg', browser_download_url: 'https://example.com/atlas.dmg' },
    { name: 'atlas.AppImage', browser_download_url: 'https://example.com/atlas.AppImage' },
  ] }] })));
  await render(Desktop);
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('.dl-ed-platforms button')];
  expect(host.querySelectorAll('.dl-ed-download-row')).toHaveLength(3);
  await act(async () => buttons.find(button => button.textContent === 'macOS')!.click());
  expect(host.querySelectorAll('.dl-ed-download-row')).toHaveLength(1);
  expect(host.querySelector<HTMLAnchorElement>('.dl-ed-download-row a')?.href).toBe('https://example.com/atlas.dmg');
  expect(buttons.find(button => button.textContent === 'macOS')?.getAttribute('aria-pressed')).toBe('true');
  await act(async () => buttons.find(button => button.textContent === 'Tous')!.click());
  expect(host.querySelectorAll('.dl-ed-download-row')).toHaveLength(3);
});

it('uses the Android CDN if the same-origin manifest fails', async () => {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.includes('android-update')) throw new Error('offline');
    return { ok: true, json: async () => url.includes('latest.json') ? { apkUrl: 'https://example.com/fallback.apk' } : [] };
  });
  vi.stubGlobal('fetch', fetchMock);
  await render(Download);
  expect(host.querySelector<HTMLAnchorElement>('.dl-cta-main')?.href).toBe('https://example.com/fallback.apk');
});

it('does not create a desktop download link when an asset has no URL', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [{ assets: [{ name: 'atlas.AppImage' }, { name: 'atlas-setup.exe' }, { name: 'atlas.dmg' }] }] })));
  await render(Desktop);
  expect(host.querySelector('.dl-hero .dl-cta-wait')?.textContent).toContain('Aucun binaire');
  expect(host.querySelector('.dl-ed-download-row a')).toBeNull();
});


it('shows the matching Android release publication date separately from its build date', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, json: async () => url.includes('android-update')
    ? { manifest: { apkUrl: 'https://example.com/atlas.apk', versionName: '1.8.0', buildDate: '2026-11-15' } }
    : [{ tag_name: 'v1.8.1', published_at: '2026-11-22T00:16:49Z' }, { tag_name: 'v1.8.0', published_at: '2026-11-17T12:03:55Z' }] })));
  await render(Download);
  expect(host.querySelectorAll('.dl-stat strong')[2].textContent).toBe('17 novembre 2026');
  expect(host.querySelector('.dl-release-date')?.textContent).toBe('Publiée le 22 novembre 2026');
  expect(host.querySelector('.dl-ed-hint')?.textContent).toContain('Build : 2026-11-15');
});

it('does not label a build date or a different release as APK publication', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, json: async () => url.includes('android-update')
    ? { apkUrl: 'https://example.com/atlas.apk', versionName: '1.7.0', buildDate: '2026-11-15' }
    : [{ tag_name: 'v1.8.0', published_at: '2026-11-17T12:03:55Z' }] })));
  await render(Download);
  expect(host.querySelectorAll('.dl-stat strong')[2].textContent).toBe('—');
});

it('searches the full release history and preserves published notes and links', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => Array.from({ length: 8 }, (_, i) => ({ tag_name: `v${i}`, body: `Notes uniques ${i}`, html_url: `https://example.com/v${i}`, published_at: '2026-11-17T12:03:55Z', assets: [] })) })));
  await render(Desktop);
  expect(host.querySelectorAll('.dl-timeline-item')).toHaveLength(6);
  await act(async () => host.querySelector<HTMLButtonElement>('.dl-timeline-more')!.click());
  expect(host.querySelectorAll('.dl-timeline-item')).toHaveLength(8);
  const search = host.querySelector<HTMLInputElement>('.dl-timeline-search input')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'uniques 7'); search.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(host.querySelectorAll('.dl-timeline-item')).toHaveLength(1);
  expect(host.querySelector('.dl-timeline-item')?.textContent).toContain('v7');
  expect(host.querySelector('.dl-timeline-item .dl-md')?.textContent).toContain('Notes uniques 7');
  expect(host.querySelector<HTMLAnchorElement>('.dl-timeline-item a')?.href).toBe('https://example.com/v7');
});

it('shows truthful Android receipt details and keeps the manifest download action', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, json: async () => url.includes('android-update') ? { manifest: { apkUrl: 'https://example.com/atlas.apk', versionName: '1.8.0', sizeBytes: 1048576 } } : [] })));
  await render(Download);
  const receipt = host.querySelector('.atlas-download-receipt')!;
  expect(receipt.textContent).toContain('1.8.0'); expect(receipt.textContent).toContain('1.0 Mo');
  expect(receipt.querySelector<HTMLAnchorElement>('.dl-cta-main')?.href).toBe('https://example.com/atlas.apk');
  expect(receipt.querySelector('.atlas-download-receipt-footer')?.getAttribute('aria-hidden')).toBe('true');
});

it('updates receipt metadata and the actual link for the selected desktop system', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, json: async () => url.includes('desktop-update')
    ? { hasRelease: true, version: '5.1', downloadUrl: 'https://example.com/setup.exe', assets: [
      { platform: 'windows', kind: 'installer', downloadUrl: 'https://example.com/setup.exe', sizeBytes: 1048576 },
      { platform: 'macos', kind: 'installer', downloadUrl: 'https://example.com/atlas.dmg', sizeBytes: 2097152 },
    ] } : [] })));
  await render(Desktop);
  const receipt = host.querySelector('.atlas-download-receipt')!;
  await act(async () => [...receipt.querySelectorAll('button')].find(button => button.textContent === 'macOS')!.click());
  expect(receipt.textContent).toContain('5.1'); expect(receipt.textContent).toContain('2.0 Mo');
  expect(receipt.querySelector<HTMLAnchorElement>('.dl-cta-main')?.href).toBe('https://example.com/atlas.dmg');
});

it.each([['Android', Download], ['bureau', Desktop]] as const)('places the %s receipt in the same hero stage as its truthful preview', async (_label, page) => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
  await render(page);
  const stage = host.querySelector('.dl-ed-hero-grid')!;
  expect(stage.querySelector('.atlas-download-receipt')).not.toBeNull();
  expect(stage.querySelector('figure.dl-ed-visual')).not.toBeNull();
  expect(stage.querySelector('.dl-ed-visual-caption')?.textContent).toContain('web');
  expect(stage.querySelector('.dl-ed-visual-caption')?.textContent).toContain('fictives');
  expect(stage.querySelector('figure')?.getAttribute('aria-describedby')).toBe(stage.querySelector('.dl-ed-visual-caption')?.id);
});

it('shows only the larger computer preview on the desktop page and retains the mobile previews on Android', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
  await render(Desktop);
  expect(host.querySelector('.dl-ed-visual--desktop .atlas-preview-desktop')).not.toBeNull();
  expect(host.querySelector('.dl-ed-visual--desktop .atlas-preview-phone')).toBeNull();
  expect(host.querySelector('.dl-ed-visual--desktop .atlas-screenshot-zoom')).not.toBeNull();
  await render(Download);
  expect(host.querySelectorAll('.dl-ed-visual--android .atlas-screenshot-zoom')).toHaveLength(2);
});
