// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../App';

vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'test-device' }));
vi.mock('../pages/Dashboard', () => ({ default: () => null }));
vi.mock('../pages/Products', () => ({ default: () => createElement('input', { 'data-testid': 'product-filter', defaultValue: '' }) }));
vi.mock('../pages/Quotes', () => ({ default: () => null }));
vi.mock('../pages/ProductHistory', () => ({ default: () => null }));
vi.mock('../components/AtlasAgent', () => ({ default: () => null }));
// Keep the real keyed PageTransition, but avoid happy-dom's rejected native animations.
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
afterEach(async () => { if (root) await act(async () => root.unmount()); await vi.dynamicImportSettled(); host?.remove(); localStorage.clear(); vi.unstubAllGlobals(); });

it('does not show the removed search in the desktop dock while keeping its other controls', async () => {
  localStorage.setItem('stock_auth_token', 'test-token');
  localStorage.setItem('stock_role', 'owner');
  localStorage.setItem('stock_auth_user', 'test');
  localStorage.setItem('atlas_welcome_completed', 'true');
  localStorage.setItem('atlas-whats-new-modal-seen', '0.9.4');
  localStorage.setItem('atlas-whats-new-seen', '0.9.4');
  window.history.replaceState({}, '', '/dashboard?mode=pc');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), { headers: { 'Content-Type': 'application/json' } })));
  host = document.createElement('div'); host.id = 'root'; document.body.appendChild(host); root = createRoot(host);
  await Promise.all([import('../pages/Dashboard'), import('../pages/Products'), import('../pages/Quotes'), import('../pages/ProductHistory'), import('../components/AtlasAgent'), import('../components/WhatsNewModal')]);
  await act(async () => { root.render(createElement(App)); });
  await vi.waitFor(() => expect(host.querySelector('.ac-desktop-dock')).not.toBeNull());
  const dock = host.querySelector<HTMLElement>('.ac-desktop-dock')!;
  expect(dock).not.toBeNull();
  expect(dock?.querySelector('[aria-label="Rechercher"]')).toBeNull();
  expect(dock?.querySelector('.ac-topbar-search-wrap')).toBeNull();
  expect(dock?.querySelector('[aria-label="Agrandir le menu"]')).toBeNull();
  expect(dock?.classList.contains('ac-topbar--compact')).toBe(false);
  expect(dock?.querySelector('[data-theme-toggle]')).not.toBeNull();
  expect(dock?.querySelector('[aria-label="Notifications"]')).not.toBeNull();
  await act(async () => dock.querySelector<HTMLButtonElement>('[aria-label="Notifications"]')!.click());
  expect(host.querySelector('.ac-notif-panel')).not.toBeNull();
  await act(async () => dock.querySelector<HTMLButtonElement>('[aria-label="Notifications"]')!.click());
  const originalScroll = Object.getOwnPropertyDescriptor(window, 'scrollY');
  try {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 200 });
    await act(async () => window.dispatchEvent(new Event('scroll')));
    expect(dock?.classList.contains('ac-topbar--compact')).toBe(true);
    const title = dock.querySelector<HTMLButtonElement>('.ac-dock-expand')!;
    expect(title.getAttribute('aria-expanded')).toBe('false');
    // Compact dock hides (but keeps mounted) its controls so open dialogs survive.
    expect(dock.querySelector<HTMLElement>('.ac-topbar-right')?.hidden).toBe(true);
    await act(async () => title.click());
    expect(title.getAttribute('aria-expanded')).toBe('true');
    expect(dock.querySelector('[aria-label="Notifications"]')).not.toBeNull();
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 275 });
    await act(async () => window.dispatchEvent(new Event('scroll')));
    expect(dock.classList.contains('ac-topbar--compact')).toBe(false);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 1000);
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 350 });
    await act(async () => window.dispatchEvent(new Event('scroll')));
    expect(dock.classList.contains('ac-topbar--compact')).toBe(true);
    await act(async () => dock.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
    expect(dock.classList.contains('ac-topbar--compact')).toBe(false);
    expect(dock.querySelector('[aria-label="Notifications"]')).not.toBeNull();
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 450 });
    clock.mockReturnValue(now + 2000);
    await act(async () => window.dispatchEvent(new Event('scroll')));
    expect(dock.classList.contains('ac-topbar--compact')).toBe(false);
    await act(async () => dock.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' })));
    expect(dock.classList.contains('ac-topbar--compact')).toBe(true);

    // Hover then tap keeps the dock expanded even after pointer leaves.
    await act(async () => dock.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
    expect(dock.classList.contains('ac-topbar--compact')).toBe(false);
    await act(async () => title.click());
    await act(async () => dock.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' })));
    expect(dock.classList.contains('ac-topbar--compact')).toBe(false);

    // Top-right page actions: hovering or keyboard-focusing the compact bar keeps it compact —
    // only the hovered/focused button widens (CSS). Tapping the bar background still pins it open.
    const actionsSlot = host.querySelector<HTMLElement>('#desktop-catalog-actions')!;
    expect(actionsSlot.classList.contains('desktop-catalog-actions-slot--compact')).toBe(true);
    await act(async () => actionsSlot.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
    expect(actionsSlot.classList.contains('desktop-catalog-actions-slot--compact')).toBe(true);
    await act(async () => actionsSlot.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' })));
    expect(actionsSlot.classList.contains('desktop-catalog-actions-slot--compact')).toBe(true);
    await act(async () => actionsSlot.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    expect(actionsSlot.classList.contains('desktop-catalog-actions-slot--compact')).toBe(true);
    await act(async () => actionsSlot.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body })));
    expect(actionsSlot.classList.contains('desktop-catalog-actions-slot--compact')).toBe(true);
    await act(async () => actionsSlot.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
    await act(async () => actionsSlot.click());
    await act(async () => actionsSlot.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' })));
    expect(actionsSlot.classList.contains('desktop-catalog-actions-slot--compact')).toBe(false);

    // Clicking a child action button via mouse and moving the cursor outside still re-minimizes actionsSlot.
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 460 });
    clock.mockReturnValue(now + 3000);
    await act(async () => window.dispatchEvent(new Event('scroll')));
    expect(actionsSlot.classList.contains('desktop-catalog-actions-slot--compact')).toBe(true);
    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    actionBtn.textContent = 'Actualiser';
    actionsSlot.appendChild(actionBtn);
    await act(async () => actionsSlot.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
    expect(actionsSlot.classList.contains('desktop-catalog-actions-slot--compact')).toBe(true);
    await act(async () => {
      actionBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
      actionBtn.focus();
      actionBtn.click();
    });
    await act(async () => document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })));
    expect(actionsSlot.classList.contains('desktop-catalog-actions-slot--compact')).toBe(true);
    actionBtn.remove();

    clock.mockRestore();
    await act(async () => host.querySelector<HTMLAnchorElement>('aside.sidebar a[href="/products"]')!.click());
    expect(host.querySelector('.ac-desktop-dock')?.classList.contains('ac-topbar--compact')).toBe(false);
    expect(host.querySelector('.ac-dock-expand')?.textContent?.trim()).toBe('Produits & stock');
    await act(async () => host.querySelector<HTMLAnchorElement>('aside.sidebar a[href="/quotes"]')!.click());
    expect(host.querySelector('.ac-dock-expand')?.textContent?.trim()).toBe('Devis');
    await act(async () => { window.history.pushState({}, '', '/products/7/historique'); window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(host.querySelector('.ac-dock-expand')?.textContent?.trim()).toBe('Historique du produit');
    // The floating dock carries no back arrow; a detail page gets its own back pill
    // (expanded at the top), and the « Tableau de bord » pill only lives on focus pages.
    expect(host.querySelector('header.ac-desktop-dock a[aria-label^="Retour"]')).toBeNull();
    expect(host.querySelector('.ac-desktop-top-row > a.ac-home-pill:not(.ac-back-pill)')).toBeNull();
    const back = host.querySelector<HTMLAnchorElement>('.ac-desktop-top-row > a.ac-back-pill');
    expect(back?.getAttribute('href')).toBe('/products');
    expect(back?.getAttribute('aria-label')).toBe('Retour : Produits');
    expect(back?.classList.contains('is-expanded')).toBe(true);
    expect(back?.querySelector('.ac-home-pill-label')?.textContent).toBe('Produits');
    await act(async () => back!.click()); // opened directly (no in-app history) → the list
    expect(host.querySelector('.ac-dock-expand')?.textContent?.trim()).toBe('Produits & stock');
    expect(host.querySelector('.ac-desktop-top-row > a.ac-home-pill')).toBeNull();
    const background = host.querySelector('main.content');
    const productFilter = host.querySelector<HTMLInputElement>('[data-testid="product-filter"]')!;
    expect(productFilter).not.toBeNull();
    productFilter.value = 'marble draft';
    await act(async () => host.querySelector<HTMLAnchorElement>('.sidebar-settings-nav a[href="/settings"]')!.click());
    for (let i = 0; i < 60 && !host.querySelector('.settings-surface'); i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    }
    expect(host.querySelector('.ac-desktop-top-row > a.ac-home-pill')).toBeNull();
    expect(host.querySelector('main.content')).toBe(background);
    const buttonNamed = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('.atlas-focus-sidebar button')).find(button => button.textContent?.trim() === name);
    await act(async () => buttonNamed('À propos')!.click());
    for (let i = 0; i < 60 && !buttonNamed('Confidentialité'); i++) await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    await act(async () => buttonNamed('Confidentialité')!.click());
    for (let i = 0; i < 60 && !host.querySelector('.privacy-foot a[href="/terms"]'); i++) await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    await act(async () => host.querySelector<HTMLAnchorElement>('.privacy-foot a[href="/terms"]')!.click());
    expect(host.querySelector('.settings-surface')).not.toBeNull();
    expect(host.querySelector('[data-testid="product-filter"]')).toBe(productFilter);
    expect(buttonNamed('Support')).toBeUndefined();
    const close = host.querySelector<HTMLAnchorElement>('.settings-surface-close')!;
    expect(close?.getAttribute('href')).toBe('/products');
    await act(async () => close.click());
    expect(host.querySelector('main.content')).toBe(background);
    expect(host.querySelector('.settings-surface')).toBeNull();
    expect(host.querySelector('[data-testid="product-filter"]')).toBe(productFilter);
    expect(productFilter.value).toBe('marble draft');
    expect(host.querySelector('.ac-dock-expand')?.textContent?.trim()).toBe('Produits & stock');
  } finally {
    if (originalScroll) Object.defineProperty(window, 'scrollY', originalScroll);
    else Reflect.deleteProperty(window, 'scrollY');
  }
});
