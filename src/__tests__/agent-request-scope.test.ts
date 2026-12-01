// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ base: 'https://one.example', fingerprint: (() => Promise.resolve('device')) as () => Promise<string> }));
vi.mock('../config', () => ({ getApiBase: () => state.base, isNativeApp: () => false }));
vi.mock('../fingerprint', () => ({ getCachedFingerprint: () => state.fingerprint() }));
import { api } from '../api';
import { clearToken, getToken, refreshSessionRole, setToken } from '../auth';

beforeEach(() => { state.base = 'https://one.example'; state.fingerprint = () => Promise.resolve('device'); localStorage.clear(); setToken('alice-token', undefined, 'alice', 'admin'); });
afterEach(() => { clearToken(); vi.unstubAllGlobals(); });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

it('does not send a pending snapshot or token after the account or server changes while fingerprint loads', async () => {
  for (const change of ['account', 'server']) {
    let finish!: (value: string) => void;
    state.fingerprint = () => new Promise(resolve => { finish = resolve; });
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const pending = api.putAgentThread('thread', { title: 'private', messages: [{ role: 'user', text: 'secret' }], expected_version: null });
    if (change === 'account') setToken('bob-token', undefined, 'bob', 'admin'); else state.base = 'https://two.example';
    finish('device');
    await expect(pending).rejects.toThrow('changé'); expect(fetcher).not.toHaveBeenCalled();
    state.base = 'https://one.example'; setToken('alice-token', undefined, 'alice', 'admin');
  }
});

it('discards a receipt if the server changes while its response is pending', async () => {
  let finish!: (response: Response) => void;
  const fetcher = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })); vi.stubGlobal('fetch', fetcher);
  const pending = api.getAgentWriteReceipt('thread', 'a'.repeat(32));
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  state.base = 'https://two.example'; finish(json({ data: { version: '1' } }));
  await expect(pending).rejects.toThrow('serveur a changé');
  expect(fetcher.mock.calls).toHaveLength(1);
});

it('does not install a role refresh returned after the API server changed', async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  const pending = refreshSessionRole('alice-token', 'device'); state.base = 'https://two.example';
  finish(json({ success: true, data: { username: 'alice', role: 'user', token: 'new-token' } }));
  expect(await pending).toBe('switched'); expect(getToken()).toBe('alice-token');
});
