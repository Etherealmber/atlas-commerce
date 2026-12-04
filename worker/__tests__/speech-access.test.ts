import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { registerAssistRoutes } from '../routes/assist';
import { runInDataScope } from '../lib/dataScope';

function appFor(username: string, authenticated: boolean) {
  const app = new Hono<any>();
  registerAssistRoutes(app, {
    authFailReason: vi.fn(async () => authenticated ? 'ok' : 'invalid'),
    sessionUserFromHeader: () => ({ username, role: 'admin' }),
    clientIp: () => '127.0.0.1',
  } as any);
  return app;
}
const request = () => new Request('https://atlas.invalid/api/agent/speech', {
  method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
  body: JSON.stringify({ language: 'fr', text: 'Bonjour' }),
});

describe('speech authorization', () => {
  it('rejects unauthenticated and demo requests before any provider or database access', async () => {
    expect((await appFor('owner', false).fetch(request(), {})).status).toBe(401);
    expect((await appFor('test', true).fetch(request(), {})).status).toBe(403);
    expect((await runInDataScope('demo:isolated', () => appFor('other', true).fetch(request(), {}))).status).toBe(403);
  });
});
