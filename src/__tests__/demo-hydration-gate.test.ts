// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'device' }));
import { clearToken, setToken } from '../auth';
import { setDemoSession } from '../lib/demoSession';
import { DemoProvider, GatedDemoChrome } from '../context/DemoContext';
import SessionHydrationGate from '../components/SessionHydrationGate';

it('waits for session hydration before starting demo chrome synchronization', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); setToken('atlasdemo.test', undefined, 'test', 'owner');
  setDemoSession({ expires_at: Date.now() + 600_000, minutes: 10, intro_seen: true });
  let finish!: (response: Response) => void;
  const requests: string[] = [];
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    requests.push(url);
    if (url.endsWith('/api/auth/me')) return new Promise<Response>(resolve => { finish = resolve; });
    return Promise.resolve(new Response(JSON.stringify({ data: { expires_at: Date.now() + 600_000, server_now: Date.now() } }), { status: 200 }));
  }));
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/products'] },
      createElement(DemoProvider, { renderChrome: false, children: createElement(SessionHydrationGate, null, createElement(GatedDemoChrome)) }))));
    expect(requests.filter(url => url.endsWith('/api/demo/session'))).toHaveLength(0);
    await act(async () => { finish(new Response(JSON.stringify({ data: { username: 'test', role: 'owner' } }), { status: 200 })); });
    expect(requests.filter(url => url.endsWith('/api/demo/session'))).toHaveLength(1);
  } finally { await act(async () => root.unmount()); host.remove(); clearToken(); vi.unstubAllGlobals(); }
});
