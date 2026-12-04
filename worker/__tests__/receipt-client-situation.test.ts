import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import { registerPublicSignedRoutes } from '../routes/publicSigned';

it('persists each receipt QR setting, reports the recorded state and records an audit event', async () => {
  let stored = 0;
  const db: any = { prepare(sql: string) { let args: any[] = []; return { bind(...a: any[]) { args = a; return this; }, async first() { return args[0] === '4' ? { id: 4 } : null; }, async run() { if (sql.includes('UPDATE receipts')) stored = args[0]; return { success: true }; } }; } };
  const audit = vi.fn(async () => {});
  const app = new Hono<any>();
  app.use('*', async (c, next) => { c.set('user', { username: 'alice', role: 'owner' }); await next(); });
  registerPublicSignedRoutes(app, { requireBizMutator: () => ({ ok: true }), writeAudit: audit, ensureReceiptSituationColumn: async () => {} } as any);
  for (const enabled of [true, false]) {
    const response = await app.request('/api/receipts/4/client-situation', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled }) }, { DB: db });
    expect(response.status).toBe(200);
    expect((await response.json() as any).data.include_client_situation).toBe(enabled ? 1 : 0);
    expect(stored).toBe(enabled ? 1 : 0);
    expect(audit).toHaveBeenLastCalledWith(db, expect.objectContaining({ username: 'alice', entity_id: '4', detail: enabled ? 'enabled' : 'disabled' }));
  }
  const missing = await app.request('/api/receipts/99/client-situation', { method: 'PATCH', body: JSON.stringify({ enabled: true }) }, { DB: db });
  expect(missing.status).toBe(404); expect(audit).toHaveBeenCalledTimes(2);
});
