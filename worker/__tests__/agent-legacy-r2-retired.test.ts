import { expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { registerMailboxRoutes } from '../routes/mailbox';
import { registerAssistRoutes, purgeAgentConversationsOlderThan } from '../routes/assist';

it('never accesses legacy R2 snapshots or transcripts when Supabase is unconfigured', async () => {
  const bucket = { list: vi.fn(), get: vi.fn(), put: vi.fn(), delete: vi.fn() };
  const app = new Hono<any>();
  const sessionUserFromHeader = () => ({ username: 'alice', role: 'owner' });
  registerMailboxRoutes(app, { sessionUserFromHeader } as any);
  registerAssistRoutes(app, { sessionUserFromHeader } as any);
  const env: any = { IMAGES: bucket, AGENT_CHAT_SECRET: 'test-secret', ENVIRONMENT: 'production' };
  const headers = { Authorization: 'Bearer session', 'Content-Type': 'application/json' };
  for (const [method, path, body] of [
    ['GET', '/api/admin/agent/threads', undefined],
    ['GET', '/api/admin/agent/threads/thread', undefined],
    ['PUT', '/api/admin/agent/threads/thread', JSON.stringify({ messages: [], expected_version: null })],
    ['DELETE', '/api/admin/agent/threads/thread', undefined],
    ['GET', '/api/assist/transcripts', undefined],
    ['GET', '/api/assist/transcripts/get?key=agent-chats/v2/alice/thread.conv', undefined],
  ] as const) {
    expect((await app.request(path, { method, headers, ...(body ? { body } : {}) }, env)).status).toBe(503);
  }
  expect((await app.request('/api/admin/agent/threads/thread', {}, env)).status).toBe(401);
  expect(await purgeAgentConversationsOlderThan(env)).toEqual({ deleted: 0 });
  for (const op of Object.values(bucket)) expect(op).not.toHaveBeenCalled();
});
