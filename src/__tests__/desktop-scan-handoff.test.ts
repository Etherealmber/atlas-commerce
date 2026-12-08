// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import DesktopScanHandoff from '../pages/DesktopScanHandoff';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => vi.restoreAllMocks());
it('directs desktop users to phone scanning while retaining mobile creation requests', async () => {
  vi.spyOn(api, 'listProductRequests').mockResolvedValue({ data: [{ id: 9, code: '123', name: 'Pierre', unit: 'kg', quantity: 2 }] });
  const close = vi.spyOn(api, 'closeProductRequest').mockResolvedValue({ success: true } as any);
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const Destination = () => createElement('p', null, JSON.stringify(useLocation().state));
  try {
    await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/scan'] }, createElement(Routes, null,
      createElement(Route, { path: '/scan', element: createElement(DesktopScanHandoff) }),
      createElement(Route, { path: '/products', element: createElement(Destination) }),
    ))));
    expect(host.textContent).toContain('Scannez depuis votre téléphone');
    expect(host.textContent).toContain('Pierre');
    expect(host.querySelector('video')).toBeNull();
    await act(async () => Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Créer produit')!.click());
    expect(host.textContent).toContain('"newWithBarcode":"123"');
    expect(close).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
