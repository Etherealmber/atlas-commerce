// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  const motion = new Proxy({}, {
    get: (_target, tag: string) => {
      if (!components.has(tag)) {
        components.set(tag, ({ children, initial, animate, transition, ...props }: any) => createElement(tag, props, children));
      }
      return components.get(tag);
    },
  });
  return { ...actual, motion };
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem('stock_auth_token', 'test-token');
  localStorage.setItem('stock_role', 'owner');
  localStorage.setItem('stock_auth_user', 'test');
  localStorage.setItem('atlas_welcome_completed', 'true');
  localStorage.setItem('atlas-theme', 'light');
  delete (window as any).atlasDesktop;
  (window as any).__atlasDesktopHost = { nativeShell: true };
  applyDesktopHostMarkers();
  window.history.replaceState({}, '', '/dashboard?mode=pc');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), {
    headers: { 'Content-Type': 'application/json' },
  })));
  host = document.createElement('div');
  host.id = 'root';
  document.body.appendChild(host);
  root = createRoot(host);
});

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

describe('first-visit What’s New modal and desktop dock', () => {
  it('lets the dock theme control work on first visit instead of swallowing the click', async () => {
    await act(async () => { root.render(createElement(App)); });
    await vi.waitFor(() => expect(host.querySelector('main.content')).not.toBeNull());
    await vi.waitFor(() => expect(document.body.querySelector('.whats-new-modal-backdrop')).not.toBeNull(), { timeout: 4000 });

    const dock = host.querySelector<HTMLElement>('.ac-desktop-dock');
    expect(dock).not.toBeNull();
    const themeBtn = dock!.querySelector<HTMLButtonElement>('[data-theme-toggle]');
    expect(themeBtn).not.toBeNull();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    await act(async () => { themeBtn!.click(); });
    await vi.waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
    expect(localStorage.getItem('atlas-theme')).toBe('dark');
    // The modal must not have been dismissed by the dock click.
    expect(document.body.querySelector('.whats-new-modal-backdrop')).not.toBeNull();
    expect(localStorage.getItem('atlas-whats-new-modal-seen')).toBeNull();

    const dismiss = document.body.querySelector<HTMLButtonElement>('.whats-new-modal-actions button.secondary');
    expect(dismiss?.textContent).toContain('Plus tard');
    await act(async () => { dismiss!.click(); });
    await vi.waitFor(() => expect(document.body.querySelector('.whats-new-modal-backdrop')).toBeNull());
    expect(localStorage.getItem('atlas-whats-new-modal-seen')).toBeTruthy();
  });

  it('keeps the popup backdrop click-through and the card interactive in CSS', () => {
    const css = readFileSync('src/styles/desktop-host.css', 'utf8').replace(/\r\n/g, '\n');
    expect(css).toMatch(/html body \.whats-new-modal-backdrop \{[^}]*pointer-events:\s*none\s*!important;/);
    expect(css).toMatch(/html body \.whats-new-modal-backdrop > \.whats-new-modal \{[^}]*pointer-events:\s*auto\s*!important;/);
    const modal = readFileSync('src/components/WhatsNewModal.tsx', 'utf8');
    expect(modal).toContain("if (event.key !== 'Escape') return;");
  });
});
