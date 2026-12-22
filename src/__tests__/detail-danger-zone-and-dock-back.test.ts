// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import QuickSaleDetail from '../pages/QuickSaleDetail';
import InvoiceDetail from '../pages/InvoiceDetail';
import ProductHistory from '../pages/ProductHistory';
import { AppDialogsProvider } from '../components/AppDialogs';
import { api } from '../api';

let host: HTMLDivElement;
let root: Root;

async function waitForNode(selector: string): Promise<Element | null> {
  for (let i = 0; i < 30; i += 1) {
    const found = host.querySelector(selector);
    if (found) return found;
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    });
  }
  return host.querySelector(selector);
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), { headers: { 'Content-Type': 'application/json' } })),
  );
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Detail page TopPageActions, Danger Zone, and ProductHistory layout', () => {
  it('QuickSaleDetail keeps only Imprimer & Remboursement in top actions and puts Annuler/Supprimer in bottom Danger Zone', async () => {
    vi.spyOn(api, 'getInvoice').mockResolvedValue({
      data: {
        id: 7,
        number: 'VR-2026-0007',
        doc_kind: 'quick_sale',
        status: 'sent',
        total: 500,
        amount_paid: 0,
        items: [],
      },
    } as any);
    vi.spyOn(api, 'getInvoicePayments').mockResolvedValue({ data: [] } as any);

    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/quick-sale/7'] },
          createElement(
            AppDialogsProvider,
            null,
            createElement(
              Routes,
              null,
              createElement(Route, { path: '/quick-sale/:id', element: createElement(QuickSaleDetail) }),
            ),
          ),
        ),
      );
    });
    const topActions = await waitForNode('.top-page-actions');
    expect(topActions).toBeTruthy();
    const topText = topActions?.textContent || '';
    expect(topText).toContain('Imprimer');
    await act(async () => topActions!.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions du ticket"]')!.click());
    expect(document.body.querySelector('[role="menu"]')?.textContent).toContain('Créer un remboursement');
    expect(topText).not.toContain('PDF');
    expect(topText).not.toContain('Ticket thermique');
    expect(topText).not.toContain('Annuler (stock)');
    expect(topText).not.toContain('Supprimer');

    const dz = host.querySelector('.ac-danger-zone');
    expect(dz).toBeTruthy();
    expect(dz?.textContent).toContain('Annuler (stock)');
    expect(dz?.querySelector('[data-atlas-delete="1"]')).toBeTruthy();
  });

  it('InvoiceDetail removes PDF/ticket clutter from top actions and renders bottom Danger Zone', async () => {
    vi.spyOn(api, 'getInvoice').mockResolvedValue({
      data: {
        id: 12,
        number: 'FAC-2026-0012',
        doc_kind: 'invoice',
        status: 'sent',
        total: 1200,
        amount_paid: 0,
        items: [],
      },
    } as any);
    vi.spyOn(api, 'getInvoicePayments').mockResolvedValue({ data: [] } as any);
    vi.spyOn(api, 'getProducts').mockResolvedValue({ data: [] } as any);
    vi.spyOn(api, 'getReceipts').mockResolvedValue({ data: [] } as any);
    vi.spyOn(api, 'ublClearance').mockResolvedValue({ data: { status: 'ready' } } as any);
    vi.spyOn(api, 'getDgiClearance').mockResolvedValue({ data: { status: 'rejected', has_xml: true } } as any);
    const simulate = vi.spyOn(api, 'ublSetStatus').mockResolvedValue({ message: 'Simulé' } as any);
    localStorage.setItem('stock_role', 'owner');

    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/invoices/12'] },
          createElement(
            AppDialogsProvider,
            null,
            createElement(
              Routes,
              null,
              createElement(Route, { path: '/invoices/:id', element: createElement(InvoiceDetail) }),
            ),
          ),
        ),
      );
    });
    const topActions = await waitForNode('.top-page-actions');
    expect(topActions).toBeTruthy();
    const topText = topActions?.textContent || '';
    expect(topText).toContain('Imprimer');
    await act(async () => topActions!.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions de la facture"]')!.click());
    expect(document.body.querySelector('[role="menu"]')?.textContent).toContain('Export UBL XML');
    expect(topText).toContain('Modifier lignes & promo');
    expect(topText).not.toContain('PDF');
    expect(topText).not.toContain('Imprimer ticket');
    expect(topText).not.toContain('Télécharger ticket');
    expect(topText).not.toContain('Ticket 80mm');
    await act(async () => topActions!.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions de la facture"]')!.click());
    const ublMenu = host.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions UBL"]')!;
    expect(ublMenu).not.toBeNull();
    await act(async () => ublMenu.click());
    expect(document.body.querySelector('[role="menu"]')?.textContent).toContain('Simuler soumis');
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === 'Simuler soumis')!.click());
    expect(simulate).toHaveBeenCalledWith(12, { status: 'submitted', note: 'Simulation locale (pas DGI)' });
    const dgiMenu = host.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions DGI"]')!;
    expect(dgiMenu).not.toBeNull();
    await act(async () => dgiMenu.click());
    expect(document.body.querySelector('[role="menu"]')?.textContent).toContain('Télécharger XML archivé');

    const dz = host.querySelector('.ac-danger-zone');
    expect(dz).toBeTruthy();
    expect(dz?.textContent).toContain('Annuler');
    expect(dz?.querySelector('[data-atlas-delete="1"]')).toBeTruthy();
  });

  it('ProductHistory moves delete button into bottom Danger Zone', async () => {
    localStorage.setItem('stock_auth_token', 't');
    localStorage.setItem('stock_role', 'admin');
    localStorage.setItem('stock_auth_user', JSON.stringify({ role: 'admin', username: 'admin' }));
    vi.spyOn(api, 'getProduct').mockResolvedValue({
      data: { id: 9, name: 'Marbre Blanc', stock_quantity: 5, track_inventory: 1, price: 250 },
    } as any);
    vi.spyOn(api, 'getProductMovements').mockResolvedValue({ data: [] } as any);

    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/products/9/historique'] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: '/products/:id/historique', element: createElement(ProductHistory) }),
          ),
        ),
      );
    });
    const topActions = await waitForNode('.top-page-actions');
    expect(topActions).toBeTruthy();
    expect(topActions?.querySelector('[data-atlas-delete="1"]')).toBeNull();
    const dz = host.querySelector('.ac-danger-zone');
    expect(dz?.querySelector('[data-atlas-delete="1"]')).toBeTruthy();
  });

  it('opens RemboursementModal in-place on QuickSaleDetail and InvoiceDetail without navigating away', async () => {
    vi.spyOn(api, 'getInvoice').mockResolvedValue({
      data: {
        id: 7,
        number: 'VR-2026-0007',
        doc_kind: 'quick_sale',
        status: 'sent',
        total: 500,
        amount_paid: 0,
        items: [{ id: 1, product_id: 2, product_name: 'Marbre', quantity: 2, unit_price: 250 }],
      },
    } as any);
    vi.spyOn(api, 'getInvoices').mockResolvedValue({ data: [] } as any);
    vi.spyOn(api, 'getInvoicePayments').mockResolvedValue({ data: [] } as any);

    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/quick-sale/7'] },
          createElement(
            AppDialogsProvider,
            null,
            createElement(
              Routes,
              null,
              createElement(Route, { path: '/quick-sale/:id', element: createElement(QuickSaleDetail) }),
              createElement(Route, { path: '/invoices', element: createElement('div', { id: 'navigated-invoices' }, 'Invoices') }),
            ),
          ),
        ),
      );
    });
    const topActions = await waitForNode('.top-page-actions');
    await act(async () => topActions!.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions du ticket"]')!.click());
    const refundBtn = Array.from(document.body.querySelectorAll('[role="menuitem"]')).find((b) => b.textContent?.includes('Créer un remboursement')) as HTMLButtonElement | undefined;
    expect(refundBtn).toBeTruthy();
    await act(async () => refundBtn!.click());

    expect(host.querySelector('#navigated-invoices')).toBeNull();
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog?.textContent).toContain('Créer un remboursement (WR)');
  });
});
