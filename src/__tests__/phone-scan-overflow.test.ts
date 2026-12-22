// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { PhoneScan } from '../mobile/PhoneApp';
import { api } from '../api';

vi.mock('../auth', async (load) => ({ ...(await load<typeof import('../auth')>()), canSell: () => true }));
vi.mock('../lib/barcodeScan', async (load) => ({ ...(await load<typeof import('../lib/barcodeScan')>()), preloadBarcodeScanner: vi.fn(), prepareZXing: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/offlineCatalog', async (load) => ({ ...(await load<typeof import('../lib/offlineCatalog')>()), isOnline: () => true, countOutbox: vi.fn().mockResolvedValue(0), countOfflineInventoryOps: vi.fn().mockResolvedValue({ pending: 0, conflicts: 0, failed: 0, blocked: 0 }), listOfflineInventoryOps: vi.fn().mockResolvedValue([]), cacheProductPlacements: vi.fn().mockResolvedValue(undefined) }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear(); localStorage.clear(); });

it('opens the scanned-product overflow inside the dialog and adds the product to the quote', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), { headers: { 'Content-Type': 'application/json' } })));
  vi.spyOn(api, 'scanBarcode').mockResolvedValue({ data: { id: 7, name: 'Marbre', stock_quantity: 4 } } as any);
  vi.spyOn(api, 'getStockLocationsForProduct').mockResolvedValue({ data: [{ id: 1, name: 'Rayon', code: 'R1', quantity: 4, revision: 2 }] } as any);
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host); const notice = vi.fn();
  try {
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(PhoneScan, { products: [], onSent: vi.fn(), onToast: notice, onDecisionVisibilityChange: vi.fn() }))));
    await act(async () => host.querySelector<HTMLButtonElement>('.ph-scan-start')!.click());
    const input = host.querySelector<HTMLInputElement>('#phone-scan-code')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'SKU-7'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Rechercher')!.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Marbre');
    const trigger = dialog.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions sur le produit"]')!;
    expect(trigger).not.toBeNull();
    await act(async () => trigger.click());
    const menu = dialog.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).not.toBeNull();
    await act(async () => menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(dialog.querySelector('[role="menu"]')).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBe(dialog);
    await act(async () => trigger.click());
    await act(async () => dialog.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
    expect(JSON.parse(sessionStorage.getItem('atlas-phone-cart')!)).toEqual({ '7': 1 });
    expect(notice).toHaveBeenCalledWith('Marbre ajouté au panier');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
