// @vitest-environment happy-dom
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'device' }));
import { startDemoFromRealSession, returnFromDemo } from '../lib/demoSwitch';
import { getToken, setToken, clearToken } from '../auth';

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); setToken('real-token', undefined, 'alice', 'owner'); });
afterEach(() => { vi.unstubAllGlobals(); });
const demo = { token: 'atlasdemo.example', username: 'test', role: 'owner', demo: { active: true, expires_at: Date.now() + 3600000 } };
it('only switches after a valid isolated session and preserves the return credential', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(demo)));
  await startDemoFromRealSession('/dashboard');
  expect(getToken()).toBe(demo.token);
  expect(JSON.parse(localStorage.getItem('atlas_demo_return_session_v1')!).token).toBe('real-token');
});
it('does not switch on a failed or invalid demo response', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ token: 'real-token', demo: { active: true } })));
  await expect(startDemoFromRealSession('/m')).rejects.toThrow();
  expect(getToken()).toBe('real-token');
  expect(localStorage.getItem('atlas_demo_return_session_v1')).toBeNull();
});
it('rejects a different account on return and leaves the demo token intact', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(demo)).mockResolvedValueOnce(Response.json({ success: true, data: { username: 'bob', role: 'owner', token: 'other' } })));
  await startDemoFromRealSession('/m');
  expect(await returnFromDemo()).toBe(false);
  expect(getToken()).toBe(demo.token);
});
it('clears return credentials on logout', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(demo)));
  await startDemoFromRealSession('/m'); clearToken();
  expect(localStorage.getItem('atlas_demo_return_session_v1')).toBeNull();
});

it('routes a demo API 401 to the ended screen without restoring a real session', async () => {
  const { api } = await import('../api');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(demo)).mockResolvedValueOnce(Response.json({ code: 'DEMO_EXPIRED' }, { status: 401 })));
  await startDemoFromRealSession('/dashboard');
  await expect(api.getAgentPreferences()).rejects.toMatchObject({ code: 'DEMO_EXPIRED' });
  expect(getToken()).toBeNull();
  expect(window.location.search).toBe('?reason=DEMO_EXPIRED');
});
