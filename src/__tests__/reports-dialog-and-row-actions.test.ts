// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Balance from '../pages/Balance';
import QuickSale from '../pages/QuickSale';
import IntegrationsPanel from '../components/IntegrationsPanel';
import { AlertsPanel } from '../components/atlas-v209-panels';
import { AppDialogsProvider } from '../components/AppDialogs';
import { RowActionsMenu } from '../components/ui/RowActionsMenu';
import PhoneDialog from '../mobile/PhoneDialog';
import { api } from '../api';
import * as exportsApi from '../lib/export';

let host: HTMLDivElement;
let root: Root;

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

describe('Balance reports dialog & QuickSale modern row actions', () => {
  it('opens Rapports PDF dialog on trigger click instead of rendering an inline report bar', async () => {
    vi.spyOn(api, 'getExpenses').mockResolvedValue({ data: [] } as any);
    vi.spyOn(api, 'getDashboard').mockResolvedValue({ data: { balance: {} } } as any);

    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(AppDialogsProvider, null, createElement(Balance)),
        ),
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // No inline report dialog before clicking trigger
    expect(document.body.querySelector('.bal-reports-modal')).toBeNull();
    const trigger = host.querySelector<HTMLButtonElement>('.bal-reports-trigger');
    expect(trigger).toBeTruthy();
    expect(trigger?.classList.contains('secondary')).toBe(true);

    await act(async () => {
      trigger!.click();
    });

    const dialog = document.body.querySelector<HTMLElement>('.bal-reports-modal');
    expect(dialog).toBeTruthy();
    expect(dialog?.getAttribute('role')).toBe('dialog');
    const download = vi.spyOn(exportsApi, 'downloadExport').mockResolvedValue(true);
    await act(async () => dialog!.querySelector<HTMLButtonElement>('[aria-label="Plus de rapports et exports"]')!.click());
    expect(dialog!.querySelector('[role="menu"]')).not.toBeNull();
    const txt = dialog?.textContent || '';
    for (const label of [
      'Solde & mouvements',
      'Stock',
      'Créances',
      'Dettes',
      'Employés & paie',
      'Tous les rapports',
      'Situation client',
      'Excel CSV',
      'Paiements CSV',
    ]) {
      expect(txt).toContain(label);
    }

    await act(async () => [...dialog!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === 'Paiements CSV')!.click());
    expect(download).toHaveBeenCalledWith('/api/export/payments', 'paiements.csv');
    const closeBtn = dialog!.querySelector<HTMLButtonElement>('button[aria-label="Fermer"]');
    expect(closeBtn).toBeTruthy();
    await act(async () => {
      closeBtn!.click();
    });
    expect(document.body.querySelector('.bal-reports-modal')).toBeNull();
  });

  it('uses secondary Tout payer and TimedUndoDelete in QuickSale rows instead of black buttons', async () => {
    vi.spyOn(api, 'getInvoices').mockResolvedValue({
      data: [
        {
          id: 42,
          number: 'VR-2026-0042',
          doc_kind: 'quick_sale',
          client_name: 'Client Test',
          issue_date: '2026-10-20',
          status: 'sent',
          total: 1200,
          amount_paid: 0,
        },
      ],
    } as any);
    vi.spyOn(api, 'getProducts').mockResolvedValue({ data: [] } as any);
    vi.spyOn(api, 'getClients').mockResolvedValue({ data: [] } as any);

    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(AppDialogsProvider, null, createElement(QuickSale)),
        ),
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const rowActions = host.querySelector('table tbody .row-actions')!;
    const buttons = Array.from(rowActions.querySelectorAll('button'));
    const toutPayer = buttons.find((b) => b.getAttribute('aria-label')?.startsWith('Tout payer'));
    expect(toutPayer).toBeTruthy();
    expect(toutPayer!.classList.contains('secondary')).toBe(true);
    expect(toutPayer!.classList.contains('success')).toBe(false);
    expect(toutPayer!.textContent).toBe('');
    expect(toutPayer!.getAttribute('data-tooltip')).toBe('Tout payer');

    // Icon-only actions: edit, full payment, delete, then overflow as rightmost.
    expect(buttons).toHaveLength(4);
    expect(buttons[3].getAttribute('aria-label')).toBe('Plus d’actions pour VR-2026-0042');
    await act(async () => buttons[3].click());
    const menu = document.body.querySelector('[role="menu"]');
    expect(menu?.textContent).toContain('Voir détails');
    expect(menu?.textContent).toContain('Paiement partiel');
    expect(menu?.textContent).toContain('Bon de livraison');
    expect(menu?.textContent).toContain('Annuler le ticket');

    const legacySuppr = buttons.find((b) => b.textContent?.trim() === 'Suppr.');
    expect(legacySuppr).toBeUndefined();

    const timedDelete = host.querySelector('table tbody [data-atlas-delete="1"]');
    expect(timedDelete).toBeTruthy();
    expect(host.querySelector('table tbody a.ac-number-link')).toBeNull();
  });
});

it('keeps integration row actions direct and requires destructive confirmation', async () => {
  vi.spyOn(api, 'listApiKeys').mockResolvedValue({ data: [{ id: 1, name: 'Test', key_prefix: 'test', scopes: 'read', created_at: '2026-01-01' }] } as any);
  vi.spyOn(api, 'listWebhooks').mockResolvedValue({ data: [{ id: 2, url: 'https://example.test/hook', events: 'invoice.created' }] } as any);
  const revoke = vi.spyOn(api, 'deleteApiKey').mockResolvedValue({} as any);
  const remove = vi.spyOn(api, 'deleteWebhook').mockResolvedValue({} as any);
  await act(async () => root.render(createElement(AppDialogsProvider, null, createElement(IntegrationsPanel))));
  const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('.row-actions button')].find(item => item.getAttribute('aria-label')?.startsWith(label))!;
  expect(button('Révoquer').querySelector('svg')).not.toBeNull();
  expect(button('Révoquer').textContent).toBe('');
  expect(button('Supprimer').querySelector('svg')).not.toBeNull();
  expect(button('Supprimer').textContent).toBe('');
  await act(async () => button('Révoquer').click());
  expect(document.body.textContent).toContain('Cette clé API ne pourra plus être utilisée.');
  expect(revoke).not.toHaveBeenCalled();
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(item => item.textContent === 'Annuler')!.click());
  await act(async () => button('Supprimer').click());
  expect(document.body.textContent).toContain('Les notifications vers cette URL s’arrêteront.');
  expect(remove).not.toHaveBeenCalled();
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(item => item.textContent === 'Supprimer')!.click());
  expect(remove).toHaveBeenCalledWith(2);
  expect(revoke).not.toHaveBeenCalled();
});

it('keeps the webhook alert test direct and executes the same test action', async () => {
  vi.spyOn(api, 'getAlertSettings').mockResolvedValue({ data: [] } as any);
  const save = vi.spyOn(api, 'saveAlertSetting').mockResolvedValue({} as any);
  vi.stubGlobal('alert', vi.fn());
  await act(async () => root.render(createElement(AlertsPanel)));
  const test = host.querySelector<HTMLButtonElement>('.row-actions button')!;
  expect(test.textContent).toBe('');
  expect(test.getAttribute('aria-label')).toContain('Tester');
  expect(test.getAttribute('data-tooltip')).toBe('Tester');
  expect(test.querySelector('svg')).not.toBeNull();
  await act(async () => test.click());
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ key: 'stock_low', test: true }));
});

it('keeps an overflow menu inside a focus-trapped dialog and Escape dismisses only the menu', async () => {
  const onClose = vi.fn();
  await act(async () => root.render(createElement(PhoneDialog, { titleId: 'test-dialog-title', onClose, children: [
    createElement('h2', { id: 'test-dialog-title', key: 'title' }, 'Test'),
    createElement(RowActionsMenu, { key: 'menu', label: 'Plus', actions: [{ key: 'one', label: 'Première', onSelect: vi.fn() }, { key: 'two', label: 'Deuxième', onSelect: vi.fn() }] })] })));
  const dialog = document.querySelector('[role="dialog"]')!;
  const trigger = dialog.querySelector<HTMLButtonElement>('[aria-label="Plus"]')!;
  await act(async () => trigger.click());
  const initialItem = dialog.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
  initialItem.focus();
  await act(async () => initialItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
  expect(dialog.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  await act(async () => trigger.click());
  const menu = dialog.querySelector('[role="menu"]')!;
  expect(menu).not.toBeNull();
  const buttons = menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
  buttons[0].focus();
  await act(async () => buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(buttons[1]);
  await act(async () => buttons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(dialog.querySelector('[role="menu"]')).toBeNull(); expect(onClose).not.toHaveBeenCalled(); expect(document.activeElement).toBe(trigger);
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(onClose).toHaveBeenCalledOnce();
});

it('exposes checked overflow options and keeps internal scrolling open', async () => {
  const select = vi.fn();
  await act(async () => root.render(createElement(RowActionsMenu, { label: 'Outils', actions: [
    { key: 'red', label: 'Rouge', checked: true, onSelect: select },
    { key: 'blue', label: 'Bleu', checked: false, onSelect: select },
  ] })));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Outils"]')!.click());
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
  const options = menu.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]');
  expect(options[0].getAttribute('aria-checked')).toBe('true');
  expect(options[1].getAttribute('aria-checked')).toBe('false');
  await act(async () => menu.dispatchEvent(new Event('scroll', { bubbles: true })));
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  await act(async () => options[1].click());
  expect(select).toHaveBeenCalledOnce();
});
