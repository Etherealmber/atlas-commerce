// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import Quotes from '../pages/Quotes';
import { AppDialogsProvider } from '../components/AppDialogs';

afterEach(() => vi.restoreAllMocks());
it('shows quotes without waiting for slow client and product lookups', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(api, 'getInvoices').mockResolvedValue({ data: [{ id: 1, number: 'DEV-001', status: 'quote', client_name: 'Client' }] } as any);
  vi.spyOn(api, 'getClients').mockReturnValue(new Promise(() => {}));
  vi.spyOn(api, 'getProducts').mockReturnValue(new Promise(() => {}));
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Quotes))));
  expect(host.textContent).toContain('DEV-001');
  await act(async () => root.unmount()); host.remove();
});

it('keeps quote confirmation direct and opens billing from the details overflow', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const quote = { id: 1, number: 'DEV-001', status: 'quote', client_name: 'Client', items: [] };
  vi.spyOn(api, 'getInvoices').mockResolvedValue({ data: [quote] } as any);
  vi.spyOn(api, 'getInvoice').mockResolvedValue({ data: quote } as any);
  vi.spyOn(api, 'getClients').mockResolvedValue({ data: [] } as any);
  vi.spyOn(api, 'getProducts').mockResolvedValue({ data: [] } as any);
  const update = vi.spyOn(api, 'updateInvoiceStatus');
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(AppDialogsProvider, null, createElement(Quotes)))));
    expect(host.querySelector('.quote-number-link')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions pour DEV-001"]')!.click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent === 'Voir détails')!.click());
    const rail = [...document.querySelectorAll<HTMLElement>('.form-actions')].find(node => node.textContent?.includes('Annuler le devis'))!;
    expect([...rail.querySelectorAll(':scope > button')].map(node => node.textContent)).toEqual(['Enregistrer les modifications', 'Annuler le devis', 'Fermer', '']);
    await act(async () => [...rail.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Annuler le devis')!.click());
    expect(document.body.textContent).toContain('Le devis passera au statut annulé');
    expect(update).not.toHaveBeenCalled();
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(node => node.textContent === 'Retour')!.click());
    await act(async () => rail.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions sur le devis"]')!.click());
    expect([...document.querySelectorAll('[role="menuitem"]')].map(node => node.textContent)).toEqual(['PDF', 'E-mail', 'Facturer']);
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent === 'Facturer')!.click());
    expect(document.body.textContent).toContain('Facture de vente');
    expect(update).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
