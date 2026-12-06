import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchRepoContributors } from '../lib/contributors';
import { fetchGithubReleaseTimes } from '../lib/releaseClock';
import { invalidateGetCache } from '../lib/perf';

beforeEach(() => { invalidateGetCache(); vi.useFakeTimers(); });
afterEach(() => { invalidateGetCache(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('deduplicates public metadata across concurrent calls and refreshes after five minutes', async () => {
  const fetcher = vi.fn(async () => Response.json([{ tag_name: 'v0.9.6', published_at: '2026-10-20T00:00:00Z' }]));
  vi.stubGlobal('fetch', fetcher);
  const [a, b] = await Promise.all([fetchGithubReleaseTimes(), fetchGithubReleaseTimes()]);
  expect(a).toEqual(b); expect(fetcher).toHaveBeenCalledTimes(1);
  await fetchGithubReleaseTimes(); expect(fetcher).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(300_001); await fetchGithubReleaseTimes(); expect(fetcher).toHaveBeenCalledTimes(2);
});
it('retries contributors after failures instead of caching a fallback', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('', {status: 503})).mockResolvedValueOnce(Response.json([{login: 'human', type: 'User'}]));
  vi.stubGlobal('fetch', fetcher);
  expect((await fetchRepoContributors()).some(c => c.login === 'human')).toBe(false);
  expect((await fetchRepoContributors()).some(c => c.login === 'human')).toBe(true);
  await fetchRepoContributors(); expect(fetcher).toHaveBeenCalledTimes(2);
});
