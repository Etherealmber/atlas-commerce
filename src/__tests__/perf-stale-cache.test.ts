import { afterEach, describe, expect, it, vi } from 'vitest';
import { dedupedGet, invalidateGetCache } from '../lib/perf';

afterEach(() => { invalidateGetCache(); vi.useRealTimers(); });

describe('stale-while-revalidate GET cache', () => {
  it('returns a stale entry immediately and refreshes it in the background', async () => {
    vi.useFakeTimers();
    let calls = 0;
    let resolveRefresh!: (v: string) => void;
    const fetchFresh = () => {
      calls++;
      if (calls === 1) return Promise.resolve('v1');
      if (calls === 2) return new Promise<string>((resolve) => { resolveRefresh = resolve; });
      return Promise.resolve('v3');
    };

    await expect(dedupedGet('page:products', fetchFresh, 100, 1000)).resolves.toBe('v1');
    expect(calls).toBe(1);

    // Within the fresh window: no fetch.
    await expect(dedupedGet('page:products', fetchFresh, 100, 1000)).resolves.toBe('v1');
    expect(calls).toBe(1);

    // Past fresh but inside stale window: old value now, refresh once in background.
    vi.advanceTimersByTime(150);
    await expect(dedupedGet('page:products', fetchFresh, 100, 1000)).resolves.toBe('v1');
    expect(calls).toBe(2);
    // A second visit while the refresh is pending still reuses the stale value.
    await expect(dedupedGet('page:products', fetchFresh, 100, 1000)).resolves.toBe('v1');
    expect(calls).toBe(2);

    resolveRefresh('v2');
    await Promise.resolve();
    await Promise.resolve();
    await expect(dedupedGet('page:products', fetchFresh, 100, 1000)).resolves.toBe('v2');
    expect(calls).toBe(2);
  });

  it('does not refill the cache from a background refresh invalidated mid-flight', async () => {
    vi.useFakeTimers();
    let calls = 0;
    let resolveRefresh!: (v: string) => void;
    const key = 'GET:/api/alerts:session:a';
    const fetchFresh = () => {
      calls++;
      if (calls === 1) return Promise.resolve('v1');
      if (calls === 2) return new Promise<string>((resolve) => { resolveRefresh = resolve; });
      return Promise.resolve('v2');
    };

    await dedupedGet(key, fetchFresh, 100, 1000);
    vi.advanceTimersByTime(150);
    await expect(dedupedGet(key, fetchFresh, 100, 1000)).resolves.toBe('v1');
    expect(calls).toBe(2);
    invalidateGetCache('GET:/api/alerts');
    resolveRefresh('stale-after-mutation');
    await Promise.resolve();
    await Promise.resolve();

    await expect(dedupedGet(key, fetchFresh, 100, 1000)).resolves.toBe('v2');
  });
});
