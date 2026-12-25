// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../App';
import { applyDesktopHostMarkers } from '../lib/desktopHost';

vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'test-device' }));
vi.mock('../pages/Dashboard', () => ({ default: () => null }));
vi.mock('../pages/Products', () => ({ default: () => createElement('input', { 'data-testid': 'product-filter', defaultValue: '' }) }));
vi.mock('../pages/Quotes', () => ({ default: () => null }));
vi.mock('../pages/ProductHistory', () => ({ default: () => null }));
vi.mock('../components/AtlasAgent', () => ({ default: () => null }));
vi.mock('motion/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('motion/react')>();
  const components = new Map<string, any>();
  const motion = new Proxy({}, { get: (_target, tag: string) => {
    if (!components.has(tag)) components.set(tag, ({ children, initial, animate, transition, ...props }: any) => createElement(tag, props, children));
    return components.get(tag);
  } });
  return { ...actual, motion };
});
vi.mock('../components/WhatsNewModal', () => ({ default: () => null }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  await vi.dynamicImportSettled();
  host?.remove();
  document.body.innerHTML = '';
  localStorage.clear();
  delete (window as any).atlasDesktop;
  delete (window as any).__atlasDesktopHost;
  document.documentElement.classList.remove('atlas-native-shell', 'theme-dark');
  document.documentElement.removeAttribute('data-atlas-native-shell');
  document.documentElement.removeAttribute('data-theme');
  window.history.replaceState({}, '', '/');
  vi.unstubAllGlobals();
});

type ModeSetup = () => void;
const normalBrowser: ModeSetup = () => {
  delete (window as any).atlasDesktop;
  delete (window as any).__atlasDesktopHost;
};
const macOSFallback: ModeSetup = () => {
  (window as any).atlasDesktop = {};
  (window as any).__atlasDesktopHost = { nativeShell: false };
};
const nativeShell: ModeSetup = () => {
  (window as any).__atlasDesktopHost = { nativeShell: true };
};

async function renderApp(setup: ModeSetup) {
  localStorage.setItem('stock_auth_token', 'test-token');
  localStorage.setItem('stock_role', 'owner');
  localStorage.setItem('stock_auth_user', 'test');
  localStorage.setItem('atlas_welcome_completed', 'true');
  localStorage.setItem('atlas-whats-new-modal-seen', '0.9.4');
  localStorage.setItem('atlas-whats-new-seen', '0.9.4');
  localStorage.setItem('atlas-theme', 'light');
  window.history.replaceState({}, '', '/dashboard?mode=pc');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), { headers: { 'Content-Type': 'application/json' } })));
  setup();
  applyDesktopHostMarkers();
  host = document.createElement('div');
  host.id = 'root';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(createElement(App)); });
  await vi.waitFor(() => expect(host.querySelector('main.content')).not.toBeNull());
  return host.querySelector<HTMLElement>('.ac-desktop-dock');
}

it.each([
  ['normal browser', normalBrowser],
  ['macOS fallback', macOSFallback],
  ['native-shell', nativeShell],
])('keeps the floating desktop dock visible in %s mode', async (_name, setup) => {
  const dock = await renderApp(setup);
  expect(dock).not.toBeNull();
  expect(host.querySelector('.ac-desktop-top-row')).not.toBeNull();
});

function collectCssFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...collectCssFiles(full));
    else if (entry.endsWith('.css')) files.push(full);
  }
  return files;
}

it('has no CSS rule that hides the floating desktop dock and keeps the native-shell force rule', () => {
  const cssFiles = collectCssFiles('src/styles');
  expect(cssFiles.length).toBeGreaterThan(0);
  const offenders: string[] = [];
  const targetsDock = /\.ac-desktop-dock[^\s,>+~]*\s*$/i;
  const hides = /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?\s*(?:!important\s*)?(?:;|\}|$))/i;
  for (const file of cssFiles) {
    const css = readFileSync(file, 'utf8')
      .replace(/\r\n/g, '\n')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = /([^{}]+)\{([^{}]*)\}/g;
    let match: RegExpExecArray | null;
    while ((match = rule.exec(css))) {
      const selector = match[1].trim();
      const body = match[2];
      if (!selector.split(',').some((part) => targetsDock.test(part.trim()))) continue;
      if (hides.test(body)) offenders.push(`${file}: ${selector}`);
    }
  }
  expect(offenders).toEqual([]);

  const hostCss = readFileSync('src/styles/desktop-host.css', 'utf8').replace(/\r\n/g, '\n');
  expect(hostCss).toMatch(/html\.atlas-native-shell \.ac-desktop-dock[\s\S]*?display:\s*flex\s*!important/);
  expect(hostCss).toMatch(/html\[data-atlas-native-shell="true"\] \.ac-desktop-dock[\s\S]*?display:\s*flex\s*!important/);
  expect(hostCss).toMatch(/html\.atlas-native-shell \.ac-desktop-dock[\s\S]*?visibility:\s*visible\s*!important/);
  expect(hostCss).toMatch(/html\[data-atlas-native-shell="true"\] \.ac-desktop-dock[\s\S]*?opacity:\s*1\s*!important/);

  const app = readFileSync('src/App.tsx', 'utf8').replace(/\r\n/g, '\n');
  expect(app).not.toMatch(/\.ac-desktop-dock[^\n]{0,160}(?:display\s*:\s*['"]?none|visibility\s*:\s*['"]?hidden|opacity\s*:\s*['"]?0)/i);
});

it('keeps the dock theme, search, notifications and profile controls working', async () => {
  const themeEvents: Event[] = [];
  const onTheme = (event: Event) => themeEvents.push(event);
  window.addEventListener('atlas-theme-change', onTheme);
  try {
    const dock = await renderApp(normalBrowser);
    expect(dock).not.toBeNull();

    const themeBtn = dock!.querySelector<HTMLButtonElement>('[data-theme-toggle]');
    expect(themeBtn).not.toBeNull();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    await act(async () => { themeBtn!.click(); });
    await vi.waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
    expect(localStorage.getItem('atlas-theme')).toBe('dark');
    expect(document.documentElement.classList.contains('theme-dark')).toBe(true);
    expect(themeEvents.length).toBe(1);

    // Native theme fallback: set atlas-theme and dispatch the sync event.
    localStorage.setItem('atlas-theme', 'light');
    await act(async () => { window.dispatchEvent(new Event('atlas-theme-change')); });
    await vi.waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
    expect(document.documentElement.classList.contains('theme-dark')).toBe(false);
    expect(themeEvents.length).toBeGreaterThanOrEqual(2);

    const searchBtn = dock!.querySelector<HTMLButtonElement>('.ac-dock-search');
    expect(searchBtn).not.toBeNull();
    await act(async () => { searchBtn!.click(); });
    await vi.waitFor(() => expect(document.body.querySelector('.gsp[role="dialog"]')).not.toBeNull());
    await act(async () => {
      document.body.querySelector('.gsp')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await vi.waitFor(() => expect(document.body.querySelector('.gsp')).toBeNull());

    const bell = dock!.querySelector<HTMLButtonElement>('.ac-topbar-bell');
    expect(bell).not.toBeNull();
    await act(async () => { bell!.click(); });
    await vi.waitFor(() => expect(host.querySelector('.ac-notif-panel')).not.toBeNull());
    expect(bell!.getAttribute('aria-expanded')).toBe('true');
    await act(async () => { bell!.click(); });
    await vi.waitFor(() => expect(host.querySelector('.ac-notif-panel')).toBeNull());
    expect(bell!.getAttribute('aria-expanded')).toBe('false');

    const profile = dock!.querySelector<HTMLButtonElement>('.ac-topbar-user-btn');
    expect(profile).not.toBeNull();
    await act(async () => { profile!.click(); });
    await vi.waitFor(() => expect(document.body.querySelector('[role="menu"]')).not.toBeNull());
    expect(profile!.getAttribute('aria-expanded')).toBe('true');
    expect(document.body.textContent).toContain('Déconnexion');
  } finally {
    window.removeEventListener('atlas-theme-change', onTheme);
  }
});
