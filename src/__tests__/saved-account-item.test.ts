// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { setToken } from '../auth';
import { SavedAccountItem } from '../components/shell/SavedAccountItem';
vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'device' }));

const account = { username: 'bob', token: 'bob-token', role: 'user', display_name: 'wrong stale name', avatar_url: 'https://wrong.example/photo', saved_at: 1 };
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });
it('loads the saved identity and photo with its own session, not the stored URL', async () => {
  setToken('alice-token', undefined, 'alice', 'user');
  const calls: Array<{url: string; auth: string}> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, auth: (init.headers as Record<string,string>).Authorization });
    if (url.endsWith('/api/auth/me')) return new Response(JSON.stringify({data:{username:'bob',display_name:'Bob',avatar_url:'https://example.com/bob'}}), {status:200});
    return new Response(new Blob(['photo'], {type:'image/png'}), {status:200, headers:{'Content-Type':'image/png'}});
  }));
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:bob', revokeObjectURL: () => {} }));
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  await act(async () => { root.render(createElement(SavedAccountItem, { account })); await new Promise(r => setTimeout(r, 20)); });
  expect(host.textContent).toContain('Bob');
  expect(host.querySelector('img')?.src).toBe('blob:bob');
  expect(calls.map(c => c.url)).toEqual(['/api/auth/me', '/api/me/avatar']);
  expect(calls.every(c => c.auth === 'Bearer bob-token')).toBe(true);
  await act(async () => root.unmount()); host.remove();
});
it('does not display a different account returned by the server', async () => {
  setToken('alice-token', undefined, 'alice', 'user');
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({data:{username:'alice',display_name:'Alice',avatar_url:'x'}}), {status:200}));
  vi.stubGlobal('fetch', fetchMock);
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  await act(async () => { root.render(createElement(SavedAccountItem, { account })); await new Promise(r => setTimeout(r, 20)); });
  expect(host.textContent).not.toContain('Alice'); expect(host.querySelector('img')).toBeNull(); expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount()); host.remove();
});
