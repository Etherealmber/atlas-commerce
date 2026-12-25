// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Actions from '../pages/Actions';
import { AppDialogsProvider } from '../components/AppDialogs';
import { api } from '../api';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('tooltip and product list visual fixes', () => {
  it('renders one viewport tooltip per button, never a duplicate CSS pseudo tooltip', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/tables.css'), 'utf8');
    expect(css).not.toContain('button[data-tooltip]::after');
    const portal = readFileSync(resolve(process.cwd(), 'src/lib/tooltipPortal.ts'), 'utf8');
    expect(portal).toContain("aria-expanded") ;
    expect(portal).toContain('ac-floating-tooltip');
  });

  it('product list rows keep artwork and name side by side for the div link wrapper', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/pages/products-catalog.css'), 'utf8');
    expect(css).toContain('html body .ac-products .pc-list-open:not(#pc-a)');
    expect(css).not.toContain('html body .ac-products a.pc-list-open:not(#pc-a)');
    expect(css).toContain('flex-direction: row !important');
  });
});

describe('Actions page alerts', () => {
  it('shows notification alerts above the actions list', async () => {
    vi.spyOn(api, 'getUnits').mockResolvedValue({ data: [] } as any);
    vi.spyOn(api, 'listMobileActions').mockResolvedValue({ data: [] } as any);
    vi.spyOn(api, 'getAlerts').mockResolvedValue({
      data: [
        { kind: 'stock_bas', severity: 'medium', label: '1 article sous le seuil', href: '/products?filter=low' },
        { kind: 'rupture', severity: 'high', label: 'test — rupture (0)', href: '/products' },
      ],
    } as any);

    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(AppDialogsProvider, null, createElement(Actions)),
        ),
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const panel = host.querySelector('section[aria-label="Alertes en cours"]');
    expect(panel).not.toBeNull();
    expect(panel!.textContent).toContain('2 alertes');
    expect(panel!.textContent).toContain('Stock bas');
    expect(panel!.textContent).toContain('1 article sous le seuil');
    expect(panel!.textContent).toContain('test — rupture (0)');
    expect(host.querySelector('[aria-label="Alertes en cours"]')!.compareDocumentPosition(host.querySelector('.ac-panel-head')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
