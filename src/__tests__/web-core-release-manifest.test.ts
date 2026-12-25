// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WEB_CORE_RELEASES_API_URL,
  WEB_CORE_WHATS_NEW_URL,
  parseWebCoreReleaseManifest,
  shortCommitSha,
  webCoreReleaseManifestUrl,
  webCoreReleaseTag,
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
    downloadUrl: 'https://github.com/Etherealmber/atlas-commerce/releases/download/v0.9.7-beta/web-core-dist.zip',
    sha256: ZIP_SHA,
    sizeBytes: 12345,
    whatsNewUrl: WEB_CORE_WHATS_NEW_URL,
    minimumDesktopVersion: null,
    notesSummary: 'Interface web 0.9.7-beta.',
    checksumsUrl: 'https://github.com/Etherealmber/atlas-commerce/releases/download/v0.9.7-beta/SHA256SUMS.txt',
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('web-core release manifest contract', () => {
  it('uses versioned public GitHub Release URLs, not the rolling tag or an Actions artifact', () => {
    expect(WEB_CORE_RELEASES_API_URL).toBe(
      'https://api.github.com/repos/Etherealmber/atlas-commerce/releases?per_page=30',
    );
    expect(webCoreReleaseTag('0.9.8-beta')).toBe('v0.9.8-beta');
    expect(webCoreReleaseManifestUrl('0.9.8-beta')).toBe(
      'https://github.com/Etherealmber/atlas-commerce/releases/download/v0.9.8-beta/manifest.json',
    );
    expect(webCoreReleaseManifestUrl('0.9.8-beta')).not.toContain('web-core-latest');
    expect(webCoreReleaseManifestUrl('0.9.8-beta')).not.toContain('/actions/');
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
    expect(() => parseWebCoreReleaseManifest(validManifest({
      downloadUrl: 'https://github.com/Etherealmber/atlas-commerce/releases/download/web-core-latest/web-core-dist.zip',
    }))).toThrow(/versioned GitHub Release/);
  });

  it('fetches the newest versioned release manifest without a token, credentials or localStorage writes', async () => {
    localStorage.setItem('stock_auth_token', 'sentinel-token');
    const releases = [
      { tag_name: 'web-core-latest', draft: false, assets: [{ name: 'manifest.json', browser_download_url: 'https://github.com/Etherealmber/atlas-commerce/releases/download/web-core-latest/manifest.json' }] },
      { tag_name: 'v0.9.7-beta', draft: false, assets: [{ name: 'manifest.json', browser_download_url: webCoreReleaseManifestUrl('0.9.7-beta') }] },
    ];
    const fetchMock = vi.fn(async (input: any) => {
      const url = String(input);
      if (url === WEB_CORE_RELEASES_API_URL) {
        return new Response(JSON.stringify(releases), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === webCoreReleaseManifestUrl('0.9.7-beta')) {
        return new Response(JSON.stringify(validManifest()), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('missing', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const release = await fetchLatestWebCoreRelease();
    expect(release?.commitSha).toBe(COMMIT);
    expect(release?.version).toBe('0.9.7-beta');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls as unknown as [string, RequestInit][]) {
      expect(String(url)).not.toContain('web-core-latest');
      expect(String(url)).not.toContain('/actions/');
      expect(init.credentials).toBe('omit');
      expect(init.cache).toBe('no-store');
      expect((init.headers as Record<string, string>)?.Authorization).toBeUndefined();
      expect(JSON.stringify(init)).not.toContain('sentinel-token');
    }
    expect(localStorage.getItem('stock_auth_token')).toBe('sentinel-token');
    expect(localStorage.length).toBe(1);
  });

  it('lists public release and prerelease channels and respects the requested channel', async () => {
    const alphaManifest = {
      ...validManifest(),
      channel: 'prerelease',
      version: '0.9.9-alpha.1',
      downloadUrl: 'https://github.com/Etherealmber/atlas-commerce/releases/download/v0.9.9-alpha.1/web-core-dist.zip',
      checksumsUrl: 'https://github.com/Etherealmber/atlas-commerce/releases/download/v0.9.9-alpha.1/SHA256SUMS.txt',
    };
    const releases = [
      { tag_name: 'v0.9.9-alpha.1', draft: false, prerelease: true, assets: [{ name: 'manifest.json', browser_download_url: webCoreReleaseManifestUrl('0.9.9-alpha.1') }] },
      { tag_name: 'v0.9.7-beta', draft: false, prerelease: false, assets: [{ name: 'manifest.json', browser_download_url: webCoreReleaseManifestUrl('0.9.7-beta') }] },
    ];
    const fetchMock = vi.fn(async (input: any) => {
      const url = String(input);
      if (url === WEB_CORE_RELEASES_API_URL) return new Response(JSON.stringify(releases), { status: 200 });
      if (url === webCoreReleaseManifestUrl('0.9.9-alpha.1')) return new Response(JSON.stringify(alphaManifest), { status: 200 });
      if (url === webCoreReleaseManifestUrl('0.9.7-beta')) return new Response(JSON.stringify(validManifest()), { status: 200 });
      return new Response('missing', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const stable = await fetchLatestWebCoreRelease({ channel: 'release' });
    expect(stable?.version).toBe('0.9.7-beta');
    expect(stable?.channel).toBe('release');
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('0.9.9-alpha.1'))).toBe(false);

    const pre = await fetchLatestWebCoreRelease({ channel: 'prerelease' });
    expect(pre?.version).toBe('0.9.9-alpha.1');
    expect(pre?.channel).toBe('prerelease');
  });

  it('returns null instead of throwing when the public releases are unavailable or invalid', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('missing', { status: 404 })));
    expect(await fetchLatestWebCoreRelease()).toBeNull();
    const releases = [{ tag_name: 'v0.9.7-beta', draft: false, assets: [{ name: 'manifest.json', browser_download_url: webCoreReleaseManifestUrl('0.9.7-beta') }] }];
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      if (String(input) === WEB_CORE_RELEASES_API_URL) return new Response(JSON.stringify(releases), { status: 200 });
      return new Response(JSON.stringify({ channel: 'release' }), { status: 200 });
    }));
    expect(await fetchLatestWebCoreRelease()).toBeNull();
  });
});
