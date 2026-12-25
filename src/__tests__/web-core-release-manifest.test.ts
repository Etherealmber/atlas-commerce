// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WEB_CORE_RELEASE_MANIFEST_URL,
  WEB_CORE_WHATS_NEW_URL,
  parseWebCoreReleaseManifest,
  shortCommitSha,
} from '../lib/webCoreReleaseManifest';
import { fetchLatestWebCoreRelease } from '../lib/webCoreUpdates';

const COMMIT = 'a'.repeat(40);
const ZIP_SHA = 'b'.repeat(64);

function validManifest(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    channel: 'release',
    commitSha: COMMIT,
    version: '0.9.7-beta',
    builtAt: '2026-12-25T12:00:00Z',
    downloadUrl: 'https://github.com/Etherealmber/atlas-commerce/releases/download/web-core-latest/web-core-dist.zip',
    sha256: ZIP_SHA,
    sizeBytes: 12345,
    whatsNewUrl: WEB_CORE_WHATS_NEW_URL,
    minimumDesktopVersion: null,
    notesSummary: 'Interface web 0.9.7-beta.',
    checksumsUrl: 'https://github.com/Etherealmber/atlas-commerce/releases/download/web-core-latest/SHA256SUMS.txt',
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('web-core release manifest contract', () => {
  it('uses a stable public GitHub Release URL, not an expiring Actions artifact', () => {
    expect(WEB_CORE_RELEASE_MANIFEST_URL).toBe(
      'https://github.com/Etherealmber/atlas-commerce/releases/download/web-core-latest/manifest.json',
    );
    expect(WEB_CORE_RELEASE_MANIFEST_URL).not.toContain('/actions/');
    expect(WEB_CORE_RELEASE_MANIFEST_URL).not.toContain('expires');
    expect(WEB_CORE_WHATS_NEW_URL).toBe('https://stock.afmarbre.com/whats-new');
  });

  it('parses a valid manifest and keeps web-core notes separate from desktop notes', () => {
    const parsed = parseWebCoreReleaseManifest(validManifest());
    expect(parsed.channel).toBe('release');
    expect(parsed.commitSha).toBe(COMMIT);
    expect(shortCommitSha(parsed.commitSha)).toBe('aaaaaaa');
    expect(parsed.version).toBe('0.9.7-beta');
    expect(parsed.builtAt).toBe('2026-12-25T12:00:00Z');
    expect(parsed.sha256).toBe(ZIP_SHA);
    expect(parsed.sizeBytes).toBe(12345);
    expect(parsed.whatsNewUrl).toBe(WEB_CORE_WHATS_NEW_URL);
    expect(parsed.notesSummary).toBe('Interface web 0.9.7-beta.');
  });

  it('rejects missing fields, bad digests, artifact URLs and desktop notes URLs', () => {
    expect(() => parseWebCoreReleaseManifest(null)).toThrow(/object required/);
    const missing = validManifest();
    delete (missing as Record<string, unknown>).commitSha;
    expect(() => parseWebCoreReleaseManifest(missing)).toThrow(/missing commitSha/);
    expect(() => parseWebCoreReleaseManifest(validManifest({ sha256: 'not-a-hash' }))).toThrow(/sha256/);
    expect(() => parseWebCoreReleaseManifest(validManifest({ commitSha: 'short' }))).toThrow(/commitSha/);
    expect(() => parseWebCoreReleaseManifest(validManifest({ sizeBytes: 0 }))).toThrow(/sizeBytes/);
    expect(() => parseWebCoreReleaseManifest(validManifest({
      downloadUrl: 'https://api.github.com/repos/Etherealmber/atlas-commerce/actions/artifacts/1/zip',
    }))).toThrow(/Actions artifact/);
    expect(() => parseWebCoreReleaseManifest(validManifest({
      whatsNewUrl: 'https://github.com/Etherealmber/atlas-commerce-desktop/releases',
    }))).toThrow(/What’s New page|desktop notes/);
  });

  it('fetches the stable manifest without a token, credentials or localStorage writes', async () => {
    localStorage.setItem('stock_auth_token', 'sentinel-token');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(validManifest()), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const release = await fetchLatestWebCoreRelease();
    expect(release?.commitSha).toBe(COMMIT);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(WEB_CORE_RELEASE_MANIFEST_URL);
    expect(init.credentials).toBe('omit');
    expect(init.cache).toBe('no-store');
    expect((init.headers as Record<string, string>)?.Authorization).toBeUndefined();
    expect(JSON.stringify(init)).not.toContain('sentinel-token');
    expect(localStorage.getItem('stock_auth_token')).toBe('sentinel-token');
    expect(localStorage.length).toBe(1);
  });

  it('returns null instead of throwing when the public manifest is unavailable or invalid', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('missing', { status: 404 })));
    expect(await fetchLatestWebCoreRelease()).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ channel: 'release' }), { status: 200 })));
    expect(await fetchLatestWebCoreRelease()).toBeNull();
  });
});
