// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  CDN1_ORIGIN,
  buildMirrorOrder,
  channelAccepts,
  parseReleaseManifest,
  verifyAssetSha256,
} from '../lib/releaseManifest';

const SHA = 'a'.repeat(64);

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: 1,
    channel: 'release',
    version: '0.9.7',
    web_version: '0.9.7',
    rust_version: '0.4.0',
    assets: [{
      platform: 'windows',
      arch: 'universal',
      kind: 'archive',
      filename: 'atlas-commerce-desktop-v0.9.7-web-dist.zip',
      path: 'app-updates/web-core/v0.9.7/atlas-commerce-desktop-v0.9.7-web-dist.zip',
      sha256: SHA,
      size_bytes: 1024,
      signature: 'minisign-signature',
    }],
    ...overrides,
  };
}

describe('release manifest contract', () => {
  it('parses release and prerelease manifests with versions, sha256 and signatures', () => {
    const parsed = parseReleaseManifest(manifest());
    expect(parsed.channel).toBe('release');
    expect(parsed.version).toBe('0.9.7');
    expect(parsed.web_version).toBe('0.9.7');
    expect(parsed.rust_version).toBe('0.4.0');
    expect(parsed.assets[0].sha256).toBe(SHA);
    expect(parsed.assets[0].signature).toBe('minisign-signature');

    const pre = parseReleaseManifest(manifest({ channel: 'prerelease', web_version: '0.9.8-beta.1' }));
    expect(pre.channel).toBe('prerelease');
    expect(pre.web_version).toBe('0.9.8-beta.1');
  });

  it('normalizes legacy stable to release and rejects invalid channels', () => {
    expect(parseReleaseManifest(manifest({ channel: 'stable' })).channel).toBe('release');
    expect(() => parseReleaseManifest(manifest({ channel: 'nightly' }))).toThrow(/channel/i);
  });

  it('enforces release/prerelease channel rules', () => {
    const stable = parseReleaseManifest(manifest({ channel: 'release' }), { expectedChannel: 'release' });
    expect(stable.channel).toBe('release');
    const pre = parseReleaseManifest(manifest({ channel: 'prerelease' }), { expectedChannel: 'prerelease' });
    expect(pre.channel).toBe('prerelease');
    expect(channelAccepts('prerelease', 'prelease' as any)).toBe(false);
    expect(channelAccepts('release', 'prerelease')).toBe(true);
    expect(() => parseReleaseManifest(manifest({ channel: 'prerelease' }), { expectedChannel: 'release' })).toThrow(/Channel mismatch/);
  });

  it('rejects invalid SHA-256, signatures and unsafe paths', () => {
    expect(() => parseReleaseManifest(manifest({ assets: [{ ...manifest().assets[0], sha256: 'not-a-hash' }] }))).toThrow(/sha256/i);
    expect(() => parseReleaseManifest(manifest({ assets: [{ ...manifest().assets[0], path: '../secrets.zip' }] }))).toThrow(/path/i);
    expect(() => parseReleaseManifest(manifest({ assets: [{ ...manifest().assets[0], path: 'https://evil.example/a.zip' }] }))).toThrow(/path/i);
    expect(() => parseReleaseManifest(manifest({ web_version: '' }))).toThrow(/web_version/i);
    expect(() => parseReleaseManifest(manifest({ rust_version: 'bad' }))).toThrow(/rust_version/i);
  });

  it('builds mirror order CDN1 -> GitHub Releases -> allow-listed proxies only', () => {
    const parsed = parseReleaseManifest(manifest());
    const asset = parsed.assets[0];
    const mirrors = buildMirrorOrder(parsed, asset, {
      proxies: ['https://ghproxy.net/', 'https://ghfast.top/', 'https://evil.example/'],
    });
    expect(mirrors.map((m) => m.source)).toEqual(['cdn1', 'github', 'proxy', 'proxy']);
    expect(mirrors[0].url).toBe(`${CDN1_ORIGIN}/${asset.path}`);
    expect(mirrors[1].url).toBe(
      `https://github.com/Etherealmber/atlas-commerce-desktop/releases/download/v0.9.7/${asset.filename}`,
    );
    expect(mirrors[2].url).toBe(`https://ghproxy.net/${mirrors[1].url}`);
    expect(mirrors[3].url).toBe(`https://ghfast.top/${mirrors[1].url}`);
    expect(mirrors.some((m) => m.url.includes('evil.example'))).toBe(false);
  });

  it('verifies SHA-256 against downloaded bytes', async () => {
    const bytes = new TextEncoder().encode('atlas-web-core');
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const sha = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    expect(await verifyAssetSha256({ sha256: sha }, bytes)).toBe(true);
    expect(await verifyAssetSha256({ sha256: SHA }, bytes)).toBe(false);
    expect(await verifyAssetSha256({ sha256: 'bad' }, bytes)).toBe(false);
  });
});
