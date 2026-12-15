// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SidebarQuickActions from '../components/shell/SidebarQuickActions';

let host: HTMLDivElement;
let root: Root;

function LocationProbe() {
  const location = useLocation();
  return createElement('output', { 'data-testid': 'location' }, JSON.stringify({
    pathname: location.pathname,
    search: location.search,
    state: location.state,
  }));
}

async function renderQuickActions(initialEntry = '/dashboard', options: { canCreateInvoice?: boolean; canCreateProduct?: boolean } = {}) {
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [initialEntry] }, createElement('div', null,
    createElement(SidebarQuickActions, {
      isCollapsed: true,
      canCreateInvoice: options.canCreateInvoice ?? true,
      canCreateProduct: options.canCreateProduct ?? true,
    }),
    createElement(LocationProbe),
  ))));
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('sidebar quick actions', () => {
  it('opens an accessible menu, supports arrow navigation, and restores trigger focus on Escape', async () => {
    await renderQuickActions();
    const trigger = host.querySelector<HTMLButtonElement>('.sidebar-quick-actions-trigger')!;
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));

    const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
    const items = Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') || []);
    expect(menu?.getAttribute('aria-label')).toBe('Actions rapides');
    expect(items).toHaveLength(4);
    expect(document.activeElement).toBe(items[0]);

    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    expect(document.activeElement).toBe(items[1]);
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })));
    expect(document.activeElement).toBe(items[3]);
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));

    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('only shows permitted creation actions and preserves the current mode when navigating', async () => {
    await renderQuickActions('/dashboard?mode=compact', { canCreateInvoice: true, canCreateProduct: false });
    const trigger = host.querySelector<HTMLButtonElement>('.sidebar-quick-actions-trigger')!;
    await act(async () => trigger.click());

    const menu = document.body.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.textContent).toContain('Nouvelle facture');
    expect(menu.textContent).not.toContain('Nouveau produit');
    const invoiceAction = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(button => button.textContent?.includes('Nouvelle facture'))!;
    await act(async () => invoiceAction.click());

    const location = JSON.parse(host.querySelector('[data-testid="location"]')?.textContent || '{}');
    expect(location).toMatchObject({
      pathname: '/invoices',
      search: '?mode=compact',
      state: { atlasQuickAction: 'new-invoice' },
    });
    expect(typeof location.state.atlasQuickActionId).toBe('string');
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });

  it('dispatches the global search and Atlas Agent open events', async () => {
    const search = vi.fn();
    const agent = vi.fn();
    window.addEventListener('atlas-search-open', search);
    window.addEventListener('atlas-agent-open', agent);
    try {
      await renderQuickActions();
      const trigger = host.querySelector<HTMLButtonElement>('.sidebar-quick-actions-trigger')!;
      await act(async () => trigger.click());
      const searchAction = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
        .find(button => button.textContent?.includes('Rechercher'))!;
      await act(async () => searchAction.click());
      expect(search).toHaveBeenCalledTimes(1);

      await act(async () => trigger.click());
      const agentAction = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
        .find(button => button.textContent?.includes('Atlas Agent'))!;
      await act(async () => agentAction.click());
      expect(agent).toHaveBeenCalledTimes(1);
      expect((agent.mock.calls[0][0] as CustomEvent).detail).toEqual({ open: true });
    } finally {
      window.removeEventListener('atlas-search-open', search);
      window.removeEventListener('atlas-agent-open', agent);
    }
  });
});
