// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../lib/bankStatementPreview', async (original) => ({ ...await original<typeof import('../lib/bankStatementPreview')>(), statementDigest: async () => 'a'.repeat(64) }));
const state = vi.hoisted(() => ({ token: 'a', get: vi.fn(), save: vi.fn(), remove: vi.fn() }));
vi.mock('../auth', () => ({ getToken: () => state.token }));
vi.mock('../api', () => ({ getBase: () => '', api: { getBankStatementMatches: state.get, saveBankStatementMatch: state.save, deleteBankStatementMatch: state.remove } }));
import BankStatementPreview from '../components/BankStatementPreview';
afterEach(() => { state.token = 'a'; vi.clearAllMocks(); });

it('requires explicit loading and confirmation, then displays saved state', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  state.get.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: [{ id: 5, row_index: 0, expense_id: 7, stale: 0 }] });
  state.save.mockResolvedValue({ success: true });
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const click = async (label: string) => {
    const button = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label));
    expect(button).toBeTruthy(); await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(createElement(BankStatementPreview, { currency: 'MAD', expenses: [{ id: 7, payment_method: 'bank', entry_type: 'expense', amount: 12.5, expense_date: '2026-01-02', description: 'Fourniture' }] })));
    const input = host.querySelector('input[type=file]') as HTMLInputElement;
    const file = new File([''], 'test.csv');
    Object.defineProperty(file, 'text', { value: async () => 'date;description;montant\n2026-01-02;Privé;-12,50' });
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(state.get).not.toHaveBeenCalled();
    await click('Charger les associations');
    await click('Choisir #7');
    expect(state.save).not.toHaveBeenCalled();
    await click('Confirmer');
    expect(state.save).toHaveBeenCalledWith(expect.objectContaining({ row_index: 0, expense_id: 7, cents: -1250, currency: 'MAD' }));
    expect(JSON.stringify(state.save.mock.calls)).not.toContain('Privé');
    expect(host.textContent).toContain('Associé : #7');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('discards a late saved-match response after the session changes', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  let resolve!: (value: any) => void;
  state.get.mockReturnValue(new Promise(r => { resolve = r; }));
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(BankStatementPreview, { currency: 'MAD', expenses: [] })));
    const input = host.querySelector('input[type=file]') as HTMLInputElement; const file = new File([''], 'a.csv');
    Object.defineProperty(file, 'text', { value: async () => 'date;description;montant\n2026-01-02;Privé;-12,50' });
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Charger les associations'))!.click());
    state.token = 'b'; await act(async () => window.dispatchEvent(new Event('atlas-profile-changed')));
    await act(async () => resolve({ data: [{ id: 1, row_index: 0, expense_id: 7, stale: 0 }] }));
    expect(host.textContent).not.toContain('Privé'); expect(host.textContent).not.toContain('Associé : #7');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('allows a new generation to load without letting an older completion unlock it', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  let first!: (v: any) => void; let second!: (v: any) => void;
  state.get.mockReturnValueOnce(new Promise(r => { first = r; })).mockReturnValueOnce(new Promise(r => { second = r; }));
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const file = () => { const f = new File([''], 'test.csv'); Object.defineProperty(f, 'text', { value: async () => 'date;description;montant\n2026-01-02;x;-12.50' }); return f; };
  const load = async () => { const input = host.querySelector('input')!; Object.defineProperty(input, 'files', { configurable: true, value: [file()] }); await act(async () => input.dispatchEvent(new Event('change', { bubbles: true }))); };
  try {
    await act(async () => root.render(createElement(BankStatementPreview, { currency: 'MAD', expenses: [] })));
    await load();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Charger les associations'))!.click());
    state.token = 'b'; await act(async () => window.dispatchEvent(new Event('atlas-profile-changed')));
    await load();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Charger les associations'))!.click());
    expect(state.get).toHaveBeenCalledTimes(2);
    await act(async () => first({ data: [{ id: 1, row_index: 0, expense_id: 99, stale: 0 }] }));
    expect(host.textContent).not.toContain('#99');
    expect([...host.querySelectorAll('button')].find(b => b.textContent?.includes('Charger les associations'))?.disabled).toBe(true);
    await act(async () => second({ data: [] }));
    expect([...host.querySelectorAll('button')].find(b => b.textContent?.includes('Actualiser les associations'))?.disabled).toBe(false);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
