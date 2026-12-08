// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { RunActionButton } from '../components/ui/RunActionButton';
import { downloadExport } from '../lib/export';

vi.mock('../auth', () => ({ getToken: () => 'test-token' }));
vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'test-device' }));
vi.mock('../api', () => ({ BASE: '' }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../components/AppDialogs', () => ({ uiToast: toast }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); toast.mockReset(); });

it('keeps a single accessible action during a real export and avoids duplicate requests or false success', async () => {
  let resolve!: (v: boolean) => void;
  const work = vi.fn(() => new Promise<boolean>(r => { resolve = r; }));
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(RunActionButton, { idleLabel: 'CSV', doneLabel: 'Téléchargé', onRun: work, size: 'xs' })));
    const button = host.querySelector('button')!;
    await act(async () => { button.click(); button.click(); });
    expect(work).toHaveBeenCalledTimes(1);
    expect(host.querySelector('button')).toBe(button);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.textContent).toContain('Export en cours…');
    expect(host.textContent).not.toContain('Annuler');
    await act(async () => resolve(false));
    expect(button.textContent).toBe('CSV');
    expect(host.textContent).not.toContain('Téléchargé');
    await act(async () => button.click());
    await act(async () => resolve(true));
    expect(button.textContent).toContain('Téléchargé');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('reports unsuccessful and empty downloads rather than signalling success', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Refusé' }), { status: 403 })).mockResolvedValueOnce(new Response('')));
  expect(await downloadExport('/api/reports/tva.csv', 'tva.csv')).toBe(false);
  expect(toast).toHaveBeenCalledWith('Refusé', 'error');
  expect(await downloadExport('/api/reports/tva.csv', 'tva.csv')).toBe(false);
  expect(toast).toHaveBeenCalledWith('Export vide — aucun fichier à télécharger.', 'error');
});

it('returns success only after a non-empty file is handed to the browser', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('a;b\n1;2', { headers: { 'Content-Disposition': 'attachment; filename="tva.csv"' } })));
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  expect(await downloadExport('/api/reports/tva.csv', 'fallback.csv')).toBe(true);
  expect(toast).toHaveBeenCalledWith('Fichier téléchargé : tva.csv', 'success');
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
  expect(click).toHaveBeenCalledOnce();
  const anchor = click.mock.instances[0] as HTMLAnchorElement;
  expect(anchor.getAttribute('href')).toBe('blob:test');
  expect(anchor.download).toBe('tva.csv');
});


it('blocks a duplicate across remounts while allowing unrelated exports and retries after timeout', async () => {
  vi.useFakeTimers();
  let finish!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { finish = resolve; });
  const fetchMock = vi.fn().mockReturnValueOnce(delayed).mockImplementation(async () => new Response('abc'));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    const first = downloadExport('/api/reports/tva.csv', 'tva.csv');
    expect(await downloadExport('/api/reports/tva.csv', 'tva.csv')).toBe(false);
    expect(toast).toHaveBeenCalledWith('Cet export est déjà en cours.', 'error');
    expect(await downloadExport('/api/reports/aging.csv', 'aging.csv')).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await first).toBe(false);
    expect(toast).toHaveBeenCalledWith('Export trop long. Réessayez.', 'error');
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
    finish(new Response('late file'));
    await Promise.resolve(); await Promise.resolve();
    expect(click).toHaveBeenCalledTimes(1);
    expect(await downloadExport('/api/reports/tva.csv', 'tva.csv')).toBe(true);
    expect(click).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it('times out a stalled response body without downloading it later', async () => {
  vi.useFakeTimers();
  let finish!: (blob: Blob) => void;
  const body = new Promise<Blob>(resolve => { finish = resolve; });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, headers: new Headers(), blob: () => body }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    const pending = downloadExport('/api/reports/tva.csv', 'tva.csv');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await pending).toBe(false);
    finish(new Blob(['late data']));
    await Promise.resolve(); await Promise.resolve();
    expect(click).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
