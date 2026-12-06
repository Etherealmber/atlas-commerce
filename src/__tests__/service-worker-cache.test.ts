import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function harness() {
  const listeners: Record<string, (event: any) => void> = {};
  const stores = new Map<string, Map<string, Response>>();
  const open = vi.fn(async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    return { match: async (request: Request) => store.get(request.url)?.clone(), put: async (request: Request, response: Response) => { store.set(request.url, response.clone()); }, keys: async () => [...store.keys()].map(url => new Request(url)), delete: async (request: Request) => store.delete(request.url) };
  });
  const caches = { open, keys: async () => [...stores.keys()], delete: vi.fn(async (key: string) => stores.delete(key)), match: vi.fn(async () => undefined) };
  const network = vi.fn(async (_request: Request): Promise<Response> => new Response('bundle', { headers: { 'content-type': 'application/javascript', 'cache-control': 'public, max-age=31536000, immutable' } }));
  const self = { location: { origin: 'https://atlas.test' }, clients: { claim: async () => {} }, addEventListener(type: string, fn: (event: any) => void) { listeners[type] = fn; } };
  runInNewContext(readFileSync('public/sw.js', 'utf8'), { self, URL, Response, Request, caches, fetch: network });
  async function send(path: string, init?: RequestInit) {
    const request = new Request(`https://atlas.test${path}`, init);
    let response!: Promise<Response>;
    const pending: Promise<unknown>[] = [];
    listeners.fetch({ request, respondWith(p: Promise<Response>) { response = p; }, waitUntil(p: Promise<unknown>) { pending.push(p); } });
    const result = await response; await Promise.all(pending); return result;
  }
  async function activate() { let pending!: Promise<void>; listeners.activate({ waitUntil(p: Promise<void>) { pending = p; } }); await pending; }
  return { send, activate, network, stores, caches };
}

describe('service worker shared assets and private data', () => {
  it('reuses hashed bundles with no revalidation, while a new hash fetches', async () => {
    const h = harness();
    expect(await (await h.send('/assets/app-Ab12Cd_3.js')).text()).toBe('bundle');
    await h.send('/assets/app-Ab12Cd_3.js');
    expect(h.network).toHaveBeenCalledTimes(1);
    await h.send('/assets/app-Ab12Cd_4.js');
    expect(h.network).toHaveBeenCalledTimes(2);
  });
  it('does not store wrong content, private responses or explicit no-store requests', async () => {
    const h = harness();
    h.network.mockResolvedValueOnce(new Response('<html>wrong</html>', { headers: { 'content-type': 'text/html' } }));
    await h.send('/assets/app-Ab12Cd_3.js');
    h.network.mockResolvedValueOnce(new Response('private', { headers: { 'content-type': 'application/javascript', 'cache-control': 'private' } }));
    await h.send('/assets/app-Ab12Cd_3.js');
    await h.send('/assets/app-Ab12Cd_3.js', { cache: 'no-store' });
    expect(h.stores.get('atlas-assets-v11')?.size).toBe(0);
    await h.send('/assets/app-Ab12Cd_3.js');
    expect(h.network).toHaveBeenCalledTimes(4);
  });
  it('bypasses cache on reload and bounds retained versioned assets', async () => {
    const h = harness();
    await h.send('/assets/app-Ab12Cd_3.js');
    await h.send('/assets/app-Ab12Cd_3.js', { cache: 'reload' });
    expect(h.network).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 260; i++) await h.send(`/assets/chunk-${String(i).padStart(8, '0')}.js`);
    expect(h.stores.get('atlas-assets-v11')?.size).toBe(256);
  });
  it('never stores or serves cached private API responses when offline', async () => {
    const h = harness();
    h.network.mockResolvedValueOnce(Response.json({ account: 'one' }));
    expect(((await (await h.send('/api/settings')).json()) as { account: string }).account).toBe('one');
    h.network.mockRejectedValueOnce(new Error('offline'));
    const res = await h.send('/api/settings', { headers: { Authorization: 'Bearer another-account' } });
    expect(res.status).toBe(503); expect(((await res.json()) as { code: string }).code).toBe('OFFLINE');
    expect(h.caches.match).not.toHaveBeenCalled();
  });
  it('purges old Atlas caches but leaves unrelated application caches alone', async () => {
    const h = harness();
    for (const key of ['atlas-api-v10', 'atlas-shell-v10', 'another-app', 'atlas-shell-v11']) h.stores.set(key, new Map());
    await h.activate();
    expect([...h.stores.keys()]).toEqual(['another-app', 'atlas-shell-v11']);
  });
});
