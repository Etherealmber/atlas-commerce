import { afterEach, expect, it, vi } from 'vitest';
import { fetchPublicDesktopAssets } from '../lib/publicDesktopRelease';
import { invalidateGetCache } from '../lib/perf';

afterEach(() => { invalidateGetCache('public:github:desktop-release-assets'); vi.unstubAllGlobals(); });

it('handles no published releases without requesting the 404 latest endpoint and deduplicates calls', async () => {
  const fetcher = vi.fn(async (_url: string) => Response.json([])); vi.stubGlobal('fetch', fetcher);
  const [a, b] = await Promise.all([fetchPublicDesktopAssets(), fetchPublicDesktopAssets()]);
  expect(a).toEqual({ windows: '', macos: '', linux: '' }); expect(b).toEqual(a);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][0]).toContain('/releases?');
});
it('uses the newest non-draft stable release and retries failed lookups', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('', { status: 500 })).mockResolvedValueOnce(Response.json([
    { draft: false, prerelease: true, assets: [{ name: 'beta.dmg', browser_download_url: 'beta' }] },
    { draft: false, prerelease: false, assets: [{ name: 'Atlas.msi', browser_download_url: 'stable' }] },
  ]));
  vi.stubGlobal('fetch', fetcher);
  await expect(fetchPublicDesktopAssets()).rejects.toThrow();
  expect((await fetchPublicDesktopAssets()).windows).toBe('stable');
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('follows full pages of prereleases to find a stable release and handles exhaustion', async () => {
  const prereleases = Array.from({ length: 100 }, () => ({ draft: false, prerelease: true }));
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(prereleases)).mockResolvedValueOnce(Response.json([{ draft: false, prerelease: false, assets: [{ name: 'Atlas.dmg', browser_download_url: 'stable' }] }]));
  vi.stubGlobal('fetch', fetcher);
  expect((await fetchPublicDesktopAssets()).macos).toBe('stable');
  expect(fetcher.mock.calls[1][0]).toContain('page=2');
  invalidateGetCache('public:github:desktop-release-assets');
  fetcher.mockResolvedValueOnce(Response.json(prereleases)).mockResolvedValueOnce(Response.json([]));
  expect(await fetchPublicDesktopAssets()).toEqual({ windows: '', macos: '', linux: '' });
});
