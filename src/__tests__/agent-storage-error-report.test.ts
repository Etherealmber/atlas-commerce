// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../fingerprint', () => ({ getCachedFingerprint: async () => 'device' }));
vi.mock('../lib/crashReporter', () => ({ reportCrash: vi.fn() }));
import { api } from '../api';
import { clearToken, setToken } from '../auth';
import { reportCrash } from '../lib/crashReporter';

beforeEach(() => { localStorage.clear(); setToken('token', undefined, 'alice', 'admin'); });
afterEach(() => { clearToken(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it('reports a storage 503 without thread id, body, or untrusted server content', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: false, code: 'AGENT_STORAGE_UNAVAILABLE', error: 'PRIVATE_UPSTREAM_VALUE' }, { status: 503, headers: { 'Retry-After': '1' } })));
  await expect(api.getAgentThread('private-thread-id')).rejects.toMatchObject({ code: 'AGENT_STORAGE_UNAVAILABLE' });
  expect(reportCrash).toHaveBeenCalledOnce();
  const [error, context] = vi.mocked(reportCrash).mock.calls[0];
  expect((error as Error).message).toBe('Stockage Agent indisponible : réponse 503');
  expect((error as Error).stack).toBe('');
  expect(context?.componentStack).toContain('Cause non déterminée');
  expect(JSON.stringify(context)).not.toMatch(/private-thread-id|PRIVATE_UPSTREAM_VALUE/);
});

it('does not report unrelated 503 responses as an Agent storage failure', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: false, code: 'DB_QUOTA_EXCEEDED' }, { status: 503 })));
  await expect(api.getAgentThread('thread')).rejects.toMatchObject({ code: 'DB_QUOTA_EXCEEDED' });
  expect(reportCrash).not.toHaveBeenCalled();
});
