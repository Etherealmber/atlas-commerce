// @vitest-environment happy-dom
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'device' }));
import { clearToken, getToken, setToken } from '../auth';
import SessionHydrationGate from '../components/SessionHydrationGate';

let host: HTMLDivElement; let root: Root;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); setToken('old', undefined, 'alice', 'admin');
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); clearToken(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

it('holds mount effects until role hydration has completed', async () => {
  let finish!: (response: Response) => void;
  const mounted = vi.fn();
  const fetcher = vi.fn((url: string) => url.endsWith('/role-refresh')
    ? Promise.resolve(json({ success: true, data: { token: 'new', role: 'user', username: 'alice' } }))
    : url.endsWith('/me') && getToken() === 'old'
      ? new Promise<Response>(resolve => { finish = resolve; })
      : Promise.resolve(json({ data: { username: 'alice', role: 'user' } })));
  vi.stubGlobal('fetch', fetcher);
  function Page() { useEffect(mounted, []); return createElement('div', null, 'Page privée'); }
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(SessionHydrationGate, null, createElement(Page)))));
  expect(host.textContent).toContain('Vérification'); expect(mounted).not.toHaveBeenCalled();
  await act(async () => { finish(json({ code: 'ROLE_CHANGED' }, 409)); });
  expect(getToken()).toBe('new'); expect(mounted).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/role-refresh'))).toHaveLength(1);
});

it('keeps the token and offers retry on unavailable session check', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(json({}, 503)).mockResolvedValueOnce(json({ data: { username: 'alice', role: 'admin' } }));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(SessionHydrationGate, null, 'Privé'))));
  expect(host.textContent).toContain('Impossible de vérifier'); expect(host.textContent).not.toContain('Privé');
  expect(getToken()).toBe('old');
  await act(async () => (host.querySelector('button') as HTMLButtonElement).click());
  expect(host.textContent).toContain('Privé'); expect(fetcher).toHaveBeenCalledTimes(2);
});

it('does not mount stale content after an account switch during hydration', async () => {
  let finish!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(SessionHydrationGate, null, 'Privé'))));
  setToken('other', undefined, 'bob', 'stock');
  await act(async () => { finish(json({ data: { username: 'alice', role: 'admin' } })); });
  expect(host.textContent).not.toContain('Privé'); expect(host.textContent).toContain('Réessayer');
  expect(getToken()).toBe('other');
});

it('bounds a stuck startup, keeps the token and ignores the late response', async () => {
  vi.useFakeTimers();
  let finish!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(SessionHydrationGate, null, 'Privé'))));
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
  expect(host.textContent).toContain('Réessayer'); expect(getToken()).toBe('old');
  await act(async () => { finish(json({ data: { username: 'alice', role: 'user' } })); });
  expect(host.textContent).not.toContain('Privé');
});

it('ignores a stale check after switching away and back to the same token', async () => {
  let finish!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(SessionHydrationGate, null, 'Privé'))));
  setToken('other', undefined, 'bob', 'stock'); setToken('old', undefined, 'alice', 'admin');
  await act(async () => { finish(json({ data: { username: 'alice', role: 'user' } })); });
  expect(host.textContent).toContain('Réessayer'); expect(host.textContent).not.toContain('Privé');
});

it('does not wait for a timeout when the browser is offline and retries when online', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const fetcher = vi.fn(async () => json({ data: { username: 'alice', role: 'admin' } }));
  vi.stubGlobal('fetch', fetcher);
  try {
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(SessionHydrationGate, null, 'Privé'))));
    expect(host.textContent).toContain('Réessayer'); expect(fetcher).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(fetcher).toHaveBeenCalledTimes(1); expect(host.textContent).toContain('Privé');
  } finally { online.mockRestore(); }
});
