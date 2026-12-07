import { dedupedGet } from './perf';

type ReleaseAsset = { name?: string; browser_download_url?: string };
export type DesktopReleaseAssets = Record<string, string>;

/** Public, low-volatility metadata. An empty release list is a normal result. */
export function fetchPublicDesktopAssets(): Promise<DesktopReleaseAssets> {
  return dedupedGet('public:github:desktop-release-assets', async () => {
    let latest: any;
    let page = 1;
    while (!latest) {
      const response = await fetch(`https://api.github.com/repos/Etherealmber/atlas-commerce-desktop/releases?per_page=100&page=${page}`, { headers: { Accept: 'application/vnd.github+json' } });
      if (!response.ok) throw new Error('Desktop releases unavailable');
      const releases: unknown = await response.json();
      if (!Array.isArray(releases)) throw new Error('Invalid desktop releases');
      latest = releases.find(r => r && !r.draft && !r.prerelease);
      if (latest || releases.length < 100) break;
      page++;
    }
    const assets: ReleaseAsset[] = Array.isArray(latest?.assets) ? latest.assets : [];
    const pick = (pattern: RegExp) => assets.find(a => typeof a.name === 'string' && pattern.test(a.name) && typeof a.browser_download_url === 'string')?.browser_download_url || '';
    return { windows: pick(/setup\.exe$/i) || pick(/\.msi$/i), macos: pick(/\.dmg$/i), linux: pick(/\.AppImage$/i) };
  }, 300_000);
}
