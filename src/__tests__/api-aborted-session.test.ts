// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { invalidateGetCache } from '../lib/perf';

vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'test' }));
afterEach(() => { localStorage.clear(); invalidateGetCache(); vi.unstubAllGlobals(); });

it('ignores a late 401 after cancellation without clearing the active session', async () => {
  localStorage.setItem('stock_auth_token', 'current-token');
  const controller = new AbortController();
  let respond!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { respond = resolve; })));
  const pending = api.backupStatus(controller.signal);
  await vi.waitFor(() => expect(respond).toBeTypeOf('function'));
  controller.abort();
  respond(new Response(JSON.stringify({ code: 'UNAUTHORIZED' }), { status: 401 }));
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(localStorage.getItem('stock_auth_token')).toBe('current-token');
});
