import { describe, expect, it, vi } from 'vitest';
import { MobileHub } from '../durable/MobileHub';

function makeHub() {
  const bag = new Map<string, unknown>();
  const sent: string[] = [];
  const sockets = [{ send: (value: string) => sent.push(value), close: vi.fn() }];
  const state: any = {
    getWebSockets: () => sockets,
    storage: {
      async get(keys: string[]) { return new Map(keys.filter(k => bag.has(k)).map(k => [k, bag.get(k)])); },
      async put(patch: Record<string, unknown>) { Object.entries(patch).forEach(([k, v]) => bag.set(k, v)); },
      async setAlarm() {}, async deleteAll() { bag.clear(); },
    },
  };
  return { hub: new MobileHub(state, {} as any), bag, sent, sockets };
}
const put = (hub: MobileHub, body: unknown) => hub.fetch(new Request('https://do/qr', { method: 'PUT', body: JSON.stringify(body) }));
describe('QR realtime notifications', () => {
  it('notifies only after persisted status changes and never includes user details', async () => {
    const { hub, bag, sent } = makeHub();
    await put(hub, { status: 'pending', created_by: 'pc-login', expires_at: new Date(Date.now() + 60000).toISOString() });
    await put(hub, { status: 'claimed', username: 'private-name', claim_fingerprint: 'private-device' });
    expect(bag.get('status')).toBe('claimed'); expect(sent).toEqual(['changed', 'changed']);
    await put(hub, { avatar_url: 'private-image' }); expect(sent).toHaveLength(2);
    await put(hub, { status: 'approved' }); expect(sent).toEqual(['changed', 'changed', 'changed']);
  });
  it('rejects non-upgrades, absent, expired and non-PC sessions', async () => {
    const { hub, bag } = makeHub();
    const req = (upgrade = false) => new Request('https://do/qr/watch', { headers: upgrade ? { Upgrade: 'websocket' } : {} });
    expect((await hub.fetch(req())).status).toBe(426);
    expect((await hub.fetch(req(true))).status).toBe(404);
    bag.set('status', 'pending'); bag.set('created_by', 'pc-login'); bag.set('expires_at', new Date(Date.now() - 1000).toISOString());
    expect((await hub.fetch(req(true))).status).toBe(404);
    bag.set('expires_at', new Date(Date.now() + 60000).toISOString()); bag.set('created_by', 'desktop-v3');
    expect((await hub.fetch(req(true))).status).toBe(404);
    bag.set('created_by', 'pc-login'); bag.set('status', 'consumed');
    expect((await hub.fetch(req(true))).status).toBe(404);
  });
  it('cleans up expired sessions and sockets', async () => {
    const { hub, bag, sockets } = makeHub(); bag.set('status', 'pending');
    await hub.alarm(); expect(bag.size).toBe(0); expect(sockets[0].close).toHaveBeenCalled();
  });
});
