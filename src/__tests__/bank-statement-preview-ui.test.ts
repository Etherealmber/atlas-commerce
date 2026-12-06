// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import BankStatementPreview from '../components/BankStatementPreview';

vi.mock('../lib/bankStatementPreview', async (original) => ({ ...await original<typeof import('../lib/bankStatementPreview')>(), statementDigest: async () => 'a'.repeat(64) }));
const session = vi.hoisted(() => ({ token: 'account-a' }));
vi.mock('../auth', () => ({ getToken: () => session.token }));
afterEach(() => { session.token = 'account-a'; vi.unstubAllGlobals(); });

it('compares locally without a network request and clears on account change', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(BankStatementPreview, { currency: 'MAD', expenses: [
      { id: 7, payment_method: 'bank', entry_type: 'expense', amount: 12.5, expense_date: '2026-01-02', description: 'Fourniture' },
      { id: 8, payment_method: 'cash', entry_type: 'expense', amount: 12.5, expense_date: '2026-01-02', description: 'Caisse' },
    ] })));
    const input = host.querySelector('input[type=file]') as HTMLInputElement;
    const file = new File([''], 'releve.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'text', { value: async () => 'date;description;montant\n2026-01-02;Achat;-12,50' });
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(host.textContent).toContain('#7 Fourniture');
    expect(host.textContent).not.toContain('#8 Caisse');
    expect(host.textContent).toContain('aucune écriture n’est modifiée');
    expect(fetcher).not.toHaveBeenCalled();
    session.token = 'account-b';
    await act(async () => window.dispatchEvent(new Event('atlas-profile-changed')));
    expect(host.textContent).not.toContain('Achat');
    expect(host.textContent).not.toContain('#7 Fourniture');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('discards an in-flight file read if the session changes', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  let resolve!: (value: string) => void;
  try {
    await act(async () => root.render(createElement(BankStatementPreview, { currency: 'MAD', expenses: [] })));
    const input = host.querySelector('input[type=file]') as HTMLInputElement;
    const file = new File([''], 'releve.csv');
    Object.defineProperty(file, 'text', { value: () => new Promise<string>(r => { resolve = r; }) });
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    session.token = 'account-b';
    await act(async () => window.dispatchEvent(new Event('atlas-profile-changed')));
    await act(async () => resolve('date;description;montant\n2026-01-02;Donnée privée;-12,50'));
    expect(host.textContent).not.toContain('Donnée privée');
  } finally { await act(async () => root.unmount()); host.remove(); }
});
