import { describe, expect, it, vi } from 'vitest';
import { fetchGithubReleaseTimes, legacyReleaseInstant, releaseAge } from '../lib/releaseClock';

describe('release clock', () => {
  it('formats minutes, hours, days and months in the user language and device timezone', () => {
    const now = new Date(2026, 5, 20, 12, 0);
    expect(releaseAge(new Date(now.getTime() - 3 * 60_000).toISOString(), 'en', now)?.label).toBe('3 minutes ago');
    expect(releaseAge(new Date(now.getTime() - 60 * 60_000).toISOString(), 'en', now)?.label).toBe('1 hour ago');
    expect(releaseAge(new Date(2026, 5, 19, 10).toISOString(), 'en', now)?.label).toBe('yesterday');
    expect(releaseAge(new Date(2026, 5, 17, 10).toISOString(), 'en', now)?.label).toBe('3 days ago');
    expect(releaseAge(new Date(2026, 4, 20, 10).toISOString(), 'en', now)?.label).toBe('last month');
    expect(releaseAge(new Date(2026, 5, 17, 10).toISOString(), 'fr', now)?.label).toContain('3 jours');
    expect(releaseAge('invalid', 'fr', now)).toBeNull();
    expect(legacyReleaseInstant('1 décembre 2026')).toBe('2026-12-01T12:00:00.000Z');
  });
  it('uses published GitHub timestamps and ignores drafts', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify([{ tag_name: 'v0.9.5-beta', published_at: '2026-06-20T10:00:00Z', draft: false }, { tag_name: 'v1.0.0', published_at: '2026-06-20T10:00:00Z', draft: true }])));
    expect(await fetchGithubReleaseTimes()).toEqual({ '0.9.5': '2026-06-20T10:00:00Z' });
    fetcher.mockRestore();
  });
});
