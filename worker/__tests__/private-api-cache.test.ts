import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { privateApiCacheHeaders } from '../lib/privateApiCache';

describe('authenticated API cache isolation', () => {
  const app = new Hono();
  app.use('/api/*', privateApiCacheHeaders);
  app.get('/api/data', c => c.json({ success: true }, 200, { 'Cache-Control': 'public, max-age=300', Vary: 'Origin' }));
  app.get('/api/fail', c => c.json({ success: false }, 503));
  it('prevents browser and shared caching for bearer, cookie and API-key requests', async () => {
    for (const headers of [{ Authorization: 'Bearer test' }, { Cookie: 'session=test' }, { 'X-Api-Key': 'test' }] as Record<string, string>[]) {
      const response = await app.request('/api/data', { headers });
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(response.headers.get('CDN-Cache-Control')).toBe('no-store');
      expect(response.headers.get('Cloudflare-CDN-Cache-Control')).toBe('no-store');
      expect(response.headers.get('Vary')).toBe('Origin, Authorization, Cookie, X-Api-Key');
    }
    expect((await app.request('/api/fail', { headers: { Authorization: 'Bearer test' } })).headers.get('Cache-Control')).toBe('private, no-store');
  });
  it('does not disable intentional public caching on unauthenticated requests', async () => {
    expect((await app.request('/api/data')).headers.get('Cache-Control')).toBe('public, max-age=300');
  });
});
