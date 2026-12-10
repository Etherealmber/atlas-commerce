import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function harness() {
  const listeners: Record<string, (event: any) => void> = {};
  const stores = new Map<string, Map<string, Response>>();
  const open = vi.fn(async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    const key = (request: Request | string) => typeof request === 'string' ? new URL(request, 'https://atlas.test').href : request.url;
    return { match: async (request: Request | string) => store.get(key(request))?.clone(), put: async (request: Request | string, response: Response) => { store.set(key(request), response.clone()); }, keys: async () => [...store.keys()].map(url => new Request(url)), delete: async (request: Request | string) => store.delete(key(request)) };
  });
  const caches = { open, keys: async () => [...stores.keys()], delete: vi.fn(async (key: string) => stores.delete(key)), match: vi.fn(async (): Promise<Response | undefined> => undefined) };
  const network = vi.fn(async (_request: Request): Promise<Response> => new Response('bundle', { headers: { 'content-type': 'application/javascript', 'cache-control': 'public, max-age=31536000, immutable' } }));
  const self = { location: { origin: 'https://atlas.test' }, clients: { claim: async () => {} }, addEventListener(type: string, fn: (event: any) => void) { listeners[type] = fn; } };
  runInNewContext(readFileSync('public/sw.js', 'utf8'), { self, URL, Response, Request, caches, fetch: network });
  async function send(path: string, init?: RequestInit) {
    const request = new Request(`https://atlas.test${path}`, init);
    if (path.startsWith('/navigate-test')) Object.defineProperty(request, 'mode', { value: 'navigate' });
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
    expect(h.stores.get('atlas-assets-v12')?.size).toBe(0);
    await h.send('/assets/app-Ab12Cd_3.js');
    expect(h.network).toHaveBeenCalledTimes(4);
  });
  it('bypasses cache on reload and bounds retained versioned assets', async () => {
    const h = harness();
    await h.send('/assets/app-Ab12Cd_3.js');
    await h.send('/assets/app-Ab12Cd_3.js', { cache: 'reload' });
    expect(h.network).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 260; i++) await h.send(`/assets/chunk-${String(i).padStart(8, '0')}.js`);
    expect(h.stores.get('atlas-assets-v12')?.size).toBe(256);
  });
  it('only reads unversioned static assets from the shell cache while revalidating', async () => {
    const h = harness();
    const url = 'https://atlas.test/logo.svg';
    h.stores.set('another-app', new Map([[url, new Response('wrong')]]));
    h.caches.match.mockResolvedValue(new Response('wrong'));
    expect(await (await h.send('/logo.svg')).text()).toBe('bundle');
    expect(h.caches.match).not.toHaveBeenCalled();
    h.stores.set('atlas-shell-v12', new Map([[url, new Response('shell')]]));
    expect(await (await h.send('/logo.svg')).text()).toBe('shell');
    expect(h.network).toHaveBeenCalledTimes(2);
  });
  it('still uses the network or 504 if the shell cache cannot be opened or read', async () => {
    const h = harness();
    h.caches.open.mockRejectedValue(new Error('cache unavailable'));
    expect(await (await h.send('/logo.svg')).text()).toBe('bundle');
    h.network.mockRejectedValueOnce(new Error('offline'));
    expect((await h.send('/logo.svg')).status).toBe(504);
    h.caches.open.mockResolvedValue({ match: async () => { throw new Error('read failed'); }, put: async () => {}, keys: async () => [], delete: async () => false });
    expect(await (await h.send('/logo.svg')).text()).toBe('bundle');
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
  it('never falls back to another application cache for navigation', async () => {
    const h = harness();
    h.caches.match.mockResolvedValue(new Response('poisoned'));
    h.network.mockRejectedValueOnce(new Error('offline'));
    const missing = await h.send('/navigate-test');
    expect(missing.status).toBe(503);
    expect(h.caches.match).not.toHaveBeenCalled();
    h.stores.set('atlas-shell-v12', new Map([['https://atlas.test/', new Response('known shell')]]));
    h.network.mockRejectedValueOnce(new Error('offline'));
    expect(await (await h.send('/navigate-test')).text()).toBe('known shell');
  });
  it('round-trips a freshly cached navigation shell for the next offline navigation', async () => {
    const h = harness();
    const page = new Response('<!doctype html><main>fresh shell</main>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    Object.defineProperty(page, 'url', { value: 'https://atlas.test/navigate-test' });
    h.network.mockResolvedValueOnce(page);

    expect(await (await h.send('/navigate-test')).text()).toContain('fresh shell');
    expect(h.stores.get('atlas-shell-v12')?.has('https://atlas.test/')).toBe(true);

    h.network.mockRejectedValueOnce(new Error('offline'));
    expect(await (await h.send('/navigate-test')).text()).toContain('fresh shell');
    expect(h.network).toHaveBeenCalledTimes(2);
  });

  it('does not store a redirect or private document as the offline shell', async () => {
    const h = harness();
    const redirected = new Response('wrong', { headers: { 'content-type': 'text/html' } });
    Object.defineProperties(redirected, { redirected: { value: true }, url: { value: 'https://atlas.test/login' } });
    h.network.mockResolvedValueOnce(redirected);
    await h.send('/navigate-test');
    const privateDoc = new Response('private', { headers: { 'content-type': 'text/html', 'cache-control': 'private' } });
    Object.defineProperty(privateDoc, 'url', { value: 'https://atlas.test/navigate-test' });
    h.network.mockResolvedValueOnce(privateDoc);
    await h.send('/navigate-test');
    expect(h.stores.get('atlas-shell-v12')?.size || 0).toBe(0);
  });
  it('purges old Atlas caches but leaves unrelated application caches alone', async () => {
    const h = harness();
    for (const key of ['atlas-api-v10', 'atlas-shell-v10', 'another-app', 'atlas-shell-v12']) h.stores.set(key, new Map());
    await h.activate();
    expect([...h.stores.keys()]).toEqual(['another-app', 'atlas-shell-v12']);
  });
});
