// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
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
  localStorage.clear();
  delete (window as any).atlasDesktop;
  delete (window as any).__atlasDesktopHost;
  document.documentElement.classList.remove('atlas-native-shell');
  document.documentElement.removeAttribute('data-atlas-native-shell');
  window.history.replaceState({}, '', '/');
  vi.unstubAllGlobals();
});

it.each([
  ['normal browser', () => { delete (window as any).atlasDesktop; delete (window as any).__atlasDesktopHost; }],
  ['macOS fallback', () => { (window as any).atlasDesktop = {}; (window as any).__atlasDesktopHost = { nativeShell: false }; }],
  ['native-shell', () => { (window as any).__atlasDesktopHost = { nativeShell: true }; }],
])('keeps the floating desktop dock visible in %s mode', async (_name, setup) => {
  localStorage.setItem('stock_auth_token', 'test-token');
  localStorage.setItem('stock_role', 'owner');
  localStorage.setItem('stock_auth_user', 'test');
  localStorage.setItem('atlas_welcome_completed', 'true');
  localStorage.setItem('atlas-whats-new-modal-seen', '0.9.4');
  localStorage.setItem('atlas-whats-new-seen', '0.9.4');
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
  expect(host.querySelector('.ac-desktop-dock')).not.toBeNull();
  expect(host.querySelector('.ac-desktop-top-row')).not.toBeNull();
});
