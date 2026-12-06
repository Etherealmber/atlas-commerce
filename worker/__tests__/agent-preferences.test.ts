import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { registerAssistRoutes } from '../routes/assist';
import { DEFAULT_AGENT_PREFERENCES } from '../../shared/agentPreferences';

describe('agent preferences', () => {
  it('authenticates, validates and separates account settings', async () => {
    const values = new Map<string, string>();
    const db = { prepare: (sql: string) => ({ bind: (...args: string[]) => ({
      first: async () => values.has(args[0]) ? { value: values.get(args[0]) } : null,
      run: async () => { if (sql.startsWith('INSERT')) values.set(args[0], args[1]); return { success: true }; },
    }) }) };
    const app = new Hono();
    registerAssistRoutes(app, {
      authFailReason: async (header: string | undefined) => header ? 'ok' : 'invalid',
      sessionUserFromHeader: (header: string | undefined) => ({ username: header?.slice(7), role: 'user' }),
      clientIp: () => '', requireOwner: async () => ({}), requireOwnerOrAdmin: async () => ({}),
      writeAudit: async () => {}, issueDeleteOtp: async () => {}, verifyDeleteOtp: async () => {},
      userMail: async () => null, syncMobileHub: async () => {}, notifyAssistApproval: async () => {},
    } as any);
    const call = (user?: string, body?: unknown) => app.request('/api/agent/preferences', { method: body === undefined ? 'GET' : 'PUT', headers: { ...(user ? { Authorization: `Bearer ${user}` } : {}), 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, { DB: db });
    expect((await call()).status).toBe(401);
    const changed = { ...DEFAULT_AGENT_PREFERENCES, effort: 'Hard', memory: false, webSearch: true };
    expect((await call('alice', changed)).status).toBe(200);
    expect((await (await call('alice')).json() as any).data).toEqual(changed);
    expect((await (await call('bob')).json() as any).data).toEqual(DEFAULT_AGENT_PREFERENCES);
    expect((await call('alice', { ...changed, username: 'bob' })).status).toBe(400);
    expect((await call('alice', { ...changed, webSearch: 'true' })).status).toBe(400);
    expect((await (await call('alice')).json() as any).data).toEqual(changed);
  });
});
