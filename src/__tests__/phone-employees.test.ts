// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Employees from '../pages/Employees';
import { api } from '../api';

let host: HTMLDivElement; let root: Root;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  vi.spyOn(api, 'getEmployees').mockResolvedValue({ data: [{ id: 12, first_name: 'Samira', last_name: 'Test', active: 1, role_title: 'Gestion', emp_number: 'EMP-12', pay_amount: 4800, pay_cycle_type: 'monthly', pay_overdue: true, next_due: '2026-11-30', phone: '0600000000' }] } as any);
  vi.spyOn(api, 'getEmployee').mockResolvedValue({ data: { id: 12, first_name: 'Samira', last_name: 'Test', active: 1 } } as any);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });
it('uses the existing employee data and actions in a phone-friendly directory', async () => {
  await act(async () => root.render(createElement(Employees, { phone: true })));
  expect(api.getEmployees).toHaveBeenCalled();
  const card = host.querySelector('.ph-employee-card')!;
  expect(card.textContent).toContain('Samira Test');
  expect(card.textContent).toContain('4 800 MAD');
  expect(card.textContent).toContain('2026-11-30 · à payer');
  expect(card.querySelector('[aria-label^="Marquer payé"]')).toBeTruthy();
  expect(card.querySelector('[aria-label^="Acompte"]')).toBeTruthy();
  await act(async () => card.querySelector<HTMLButtonElement>('[aria-label="Détails et historique de Samira Test"]')!.click());
  expect(api.getEmployee).toHaveBeenCalledWith(12);
  expect(host.textContent).toContain('Samira Test');
});
it('keeps the original desktop table', async () => {
  await act(async () => root.render(createElement(Employees)));
  expect(host.querySelector('table tbody')?.textContent).toContain('Samira Test');
  expect(host.querySelector('.ph-employee-card')).toBeNull();
  const paid = [...host.querySelectorAll<HTMLButtonElement>('table button')].find(b => b.getAttribute('aria-label')?.startsWith('Marquer payé'));
  expect(paid?.classList.contains('secondary')).toBe(true);
  expect(host.querySelector('.page-header h1')?.classList.contains('sr-only')).toBe(true);
  expect(host.querySelector('.page-header .dock-page-actions')).not.toBeNull();
});

it('opens the existing payment confirmation without submitting a payment', async () => {
  const pay = vi.spyOn(api, 'payEmployee');
  await act(async () => root.render(createElement(Employees, { phone: true })));
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('.ph-employee-more button')].find(button => (button.getAttribute('aria-label') || '').startsWith('Marquer payé'))!.click());
  expect(document.body.querySelector('.modal-overlay')?.textContent).toContain('Marquer payé');
  expect(pay).not.toHaveBeenCalled();
});

it('keeps primary employee actions visible and exposes secondary actions in the menu', async () => {
  await act(async () => root.render(createElement(Employees)));
  const actions = host.querySelector('table tbody .row-actions')!;
  expect(actions.textContent?.trim()).toBe('');
  expect(actions.querySelector('[aria-label^="Fiche de"]')).toBeTruthy();
  expect(actions.querySelector('[aria-label^="Marquer payé"]')).toBeTruthy();
  expect(actions.querySelector('[aria-label^="Acompte"]')).toBeTruthy();
  const menuTrigger = actions.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions pour Samira Test"]')!;
  expect(Array.from(actions.querySelectorAll('button')).at(-1)).toBe(menuTrigger);
  await act(async () => menuTrigger.click());
  const menu = document.body.querySelector('[role="menu"]')!;
  expect(menu.textContent).toContain('Voir détails');
  expect(menu.textContent).toContain('Situation RH');
  expect(menu.textContent).toContain('Démissionner');
  await act(async () => [...menu.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Démissionner'))!.click());
  expect(document.body.querySelector('.modal-overlay')?.textContent).toContain('Démission');
});

it('retains the timed delete for inactive employees alongside reactivation', async () => {
  vi.mocked(api.getEmployees).mockResolvedValue({ data: [{ id: 12, first_name: 'Samira', last_name: 'Test', active: 0 }] } as any);
  await act(async () => root.render(createElement(Employees)));
  const actions = host.querySelector('table tbody .row-actions')!;
  expect(actions.querySelector('[aria-label^="Réactiver"]')).toBeTruthy();
  expect(actions.querySelector('[data-atlas-delete="1"]')).toBeTruthy();
  await act(async () => actions.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions pour Samira Test"]')!.click());
  expect(document.body.querySelector('[role="menu"]')?.textContent).toContain('Situation RH');
  expect(document.body.querySelector('[role="menu"]')?.textContent).not.toContain('Démissionner');
});
