import { describe, expect, it } from 'vitest';
import { serveAppUpdatesAsset } from '../routes/androidRelease';

class MemBucket {
  store = new Map<string, { body: Uint8Array; httpMetadata: Record<string, string>; etag: string }>();
  async put(key: string, body: string | Uint8Array, opts: { httpMetadata?: Record<string, string> } = {}) {
    this.store.set(key, {
      body: typeof body === 'string' ? new TextEncoder().encode(body) : body,
      httpMetadata: opts.httpMetadata || {},
      etag: 'etag-' + key,
    });
  }
  async head(key: string) {
    const item = this.store.get(key);
    return item ? { size: item.body.byteLength, etag: item.etag, httpMetadata: item.httpMetadata } : null;
  }
  async get(key: string) {
    const item = this.store.get(key);
    return item ? { body: item.body, size: item.body.byteLength, etag: item.etag, httpMetadata: item.httpMetadata } : null;
  }
}

const bucket = new MemBucket();
const env = {
  IMAGES: bucket,
  CDN_ALLOWED_ORIGINS: 'https://extra.example',
} as any;

describe('CDN1 shared manifest and web-core assets', () => {
  it('allows GET/HEAD/OPTIONS with CORS for allowed origins only', async () => {
    const origin = 'https://stock.afmarbre.com';
    const get = await serveAppUpdatesAsset(
      new Request('https://cdn1.afmarbre.com/app-updates/manifests/release.json', { headers: { Origin: origin } }),
      env,
    );
    expect(get.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(get.headers.get('Access-Control-Allow-Methods')).toContain('GET');
    expect(get.headers.get('Access-Control-Allow-Methods')).toContain('HEAD');

    const options = await serveAppUpdatesAsset(
      new Request('https://cdn1.afmarbre.com/app-updates/web-core/v0.9.7/web-dist.zip', {
        method: 'OPTIONS', headers: { Origin: 'https://extra.example' },
      }),
      env,
    );
    expect(options.status).toBe(204);
    expect(options.headers.get('Access-Control-Allow-Origin')).toBe('https://extra.example');

    const denied = await serveAppUpdatesAsset(
      new Request('https://cdn1.afmarbre.com/app-updates/web-core/v0.9.7/web-dist.zip', {
        method: 'OPTIONS', headers: { Origin: 'https://evil.example' },
      }),
      env,
    );
    expect(denied.status).toBe(403);
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('short TTL on manifests, immutable cache on versioned web-core archives', async () => {
    await new Map<string, string>([
      ['app-updates/manifests/release.json', '{"channel":"release"}'],
      ['app-updates/web-core/v0.9.7/atlas-web-dist.zip', 'zip'],
    ]).forEach((body, key) => bucket.put(key, body, { httpMetadata: { contentType: 'application/zip' } }));

    const manifest = await serveAppUpdatesAsset(
      new Request('https://cdn1.afmarbre.com/app-updates/manifests/release.json'),
      env,
    );
    expect(manifest.headers.get('Cache-Control')).toBe('public, max-age=60, must-revalidate');

    const archive = await serveAppUpdatesAsset(
      new Request('https://cdn1.afmarbre.com/app-updates/web-core/v0.9.7/atlas-web-dist.zip'),
      env,
    );
    expect(archive.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');

    const head = await serveAppUpdatesAsset(
      new Request('https://cdn1.afmarbre.com/app-updates/web-core/v0.9.7/atlas-web-dist.zip', { method: 'HEAD' }),
      env,
    );
    expect(head.status).toBe(200);
    expect(head.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
  });

  it('keeps existing paths working and rejects traversal', async () => {
    const missing = await serveAppUpdatesAsset(
      new Request('https://cdn1.afmarbre.com/app-updates/other/file.zip'),
      env,
    );
    expect(missing.status).toBe(404);
    const traversal = await serveAppUpdatesAsset(
      new Request('https://cdn1.afmarbre.com/app-updates/web-core/../secrets.json'),
      env,
    );
    expect(traversal.status).toBe(404);
  });
});
