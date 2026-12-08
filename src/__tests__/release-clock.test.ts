import { describe, expect, it, vi } from 'vitest';
import { invalidateGetCache } from '../lib/perf';
import { fetchGithubReleaseTimes, legacyReleaseInstant, releaseAge } from '../lib/releaseClock';

describe('release clock', () => {
  it('formats minutes, hours, days and months in the user language and device timezone', () => {
    const now = new Date(2026, 5, 20, 12, 0);
    expect(releaseAge(new Date(now.getTime() - 3 * 60_000).toISOString(), 'en', now)?.label).toBe('today');
    expect(releaseAge(new Date(now.getTime() - 60 * 60_000).toISOString(), 'en', now)?.label).toBe('today');
    expect(releaseAge(new Date(now.getTime() - 5 * 3600_000).toISOString(), 'en', now)?.label).toBe('today');
    expect(releaseAge(new Date(2026, 5, 19, 10).toISOString(), 'en', now)?.label).toBe('yesterday');
    expect(releaseAge(new Date(2026, 5, 17, 10).toISOString(), 'en', now)?.label).toBe('3 days ago');
    expect(releaseAge(new Date(2026, 4, 20, 10).toISOString(), 'en', now)?.label).toBe('last month');
    expect(releaseAge(new Date(2026, 5, 17, 10).toISOString(), 'fr', now)?.label).toContain('3 jours');
    expect(releaseAge('invalid', 'fr', now)).toBeNull();
    expect(legacyReleaseInstant('1 décembre 2026')).toBe('2026-12-01T12:00:00.000Z');
  });
  it('does not say today before a same-day publication instant', () => {
    const now = new Date(2026, 5, 20, 12, 0);
    expect(releaseAge(new Date(2026, 5, 20, 12, 12).toISOString(), 'en', now)?.label).toBe('in 12 minutes');
    expect(releaseAge(new Date(2026, 5, 20, 12, 12).toISOString(), 'en', new Date(2026, 5, 20, 12, 12))?.label).toBe('today');
  });
  it('crosses midnight in the China timezone at the specified instant', () => {
    const previous = process.env.TZ;
    try {
      process.env.TZ = 'Asia/Shanghai';
      const instant = '2026-12-08T16:00:00Z';
      expect(releaseAge(instant, 'en', new Date('2026-12-08T15:48:00Z'))?.label).toBe('tomorrow');
      expect(releaseAge(instant, 'en', new Date('2026-12-08T16:00:00Z'))?.label).toBe('today');
      expect(releaseAge(instant, 'en', new Date('2026-12-09T16:00:00Z'))?.label).toBe('yesterday');
    } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
  });
  it('uses published GitHub timestamps and ignores drafts', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify([{ tag_name: 'v0.9.5-beta', published_at: '2026-06-20T10:00:00Z', draft: false }, { tag_name: 'v1.0.0', published_at: '2026-06-20T10:00:00Z', draft: true }])));
    expect(await fetchGithubReleaseTimes()).toEqual({ '0.9.5': '2026-06-20T10:00:00Z' });
    fetcher.mockRestore();
  });
  it('shares partial pages with concurrent callers without caching a failed fetch', async () => {
    invalidateGetCache('public:github:release-times');
    const page = Array.from({ length: 100 }, (_, i) => ({ tag_name: `v1.0.${i}`, published_at: '2026-06-20T10:00:00Z' }));
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(page)))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response('[]'));
    const [first, second] = await Promise.all([fetchGithubReleaseTimes(), fetchGithubReleaseTimes()]);
    expect(first).toEqual(second);
    expect(first['1.0.0']).toBe('2026-06-20T10:00:00Z');
    expect(await fetchGithubReleaseTimes()).toEqual({});
    expect(fetcher).toHaveBeenCalledTimes(3);
    fetcher.mockRestore();
    invalidateGetCache('public:github:release-times');
  });

});
