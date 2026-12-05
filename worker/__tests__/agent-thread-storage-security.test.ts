import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { registerMailboxRoutes } from '../routes/mailbox';

function app() {
  const router = new Hono<any>();
  registerMailboxRoutes(router, { sessionUserFromHeader: () => ({ username: 'alice', role: 'owner' }) } as any);
  return router;
}
const request = () => new Request('https://example.test/api/admin/agent/threads/thread1', {
  method: 'PUT', headers: { Authorization: 'Bearer session', 'Content-Type': 'application/json' },
  body: JSON.stringify({ title: 'private', messages: [{ role: 'user', text: 'secret message' }] }),
});

describe('agent thread storage security', () => {
  it('does not create a new object using the legacy hardcoded key', async () => {
    const put = vi.fn();
    const res = await app().fetch(request(), { IMAGES: { put } } as any);
    expect(res.status).toBe(503);
    expect((await res.json() as any).code).toBe('AGENT_STORAGE_UNAVAILABLE');
    expect(put).not.toHaveBeenCalled();
  });
  it('does not fall back to writing plaintext conversations to KV', async () => {
    const put = vi.fn();
    const res = await app().fetch(request(), { CACHE: { put } } as any);
    expect(res.status).toBe(503);
    expect((await res.json() as any).code).toBe('AGENT_STORAGE_UNAVAILABLE');
    expect(put).not.toHaveBeenCalled();
  });
});

it('reports unavailable R2 instead of pretending history is empty', async () => {
  const response = await app().fetch(new Request('https://example.test/api/admin/agent/threads', { headers: { Authorization: 'Bearer session' } }), { CACHE: { get: vi.fn() } } as any);
  expect(response.status).toBe(503);
  expect((await response.json() as any).code).toBe('AGENT_STORAGE_UNAVAILABLE');
});

it('categorizes a failed Supabase list without exposing keys or upstream data', async () => {
  const response = await app().request('/api/admin/agent/threads', { headers: { Authorization: 'Bearer session' } }, { ENVIRONMENT: 'production', AGENT_HISTORY_STORAGE: 'supabase' } as any);
  expect(response.status).toBe(503);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(await response.json()).toMatchObject({ code: 'AGENT_STORAGE_UNAVAILABLE', diagnostic: { stage: 'list', reason: 'key_missing' } });
});
