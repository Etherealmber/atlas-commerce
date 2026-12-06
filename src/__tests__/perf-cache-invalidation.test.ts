import { afterEach, describe, expect, it, vi } from 'vitest';
import { dedupedGet, invalidateGetCache, peekFreshGet } from '../lib/perf';

afterEach(() => { invalidateGetCache(); vi.useRealTimers(); });
describe('session-scoped fresh cache', () => {
  it('only exposes fresh cached data for its exact session key', async () => {
    vi.useFakeTimers();
    await dedupedGet('GET:/api/settings:session:a', async () => ({ data: { name: 'A' } }), 100);
    expect(peekFreshGet('GET:/api/settings:session:a')).toEqual({ data: { name: 'A' } });
    expect(peekFreshGet('GET:/api/settings:session:b')).toBeUndefined();
    vi.advanceTimersByTime(101);
    expect(peekFreshGet('GET:/api/settings:session:a')).toBeUndefined();
  });
  it('does not reuse or repopulate an invalidated in-flight response', async () => {
    const key = 'GET:/api/settings:session:a';
    let resolveOld!: (v: string) => void;
    const old = dedupedGet(key, () => new Promise<string>(resolve => { resolveOld = resolve; }), 1000);
    invalidateGetCache('GET:/api/settings');
    let resolveNew!: (v: string) => void;
    const fresh = dedupedGet(key, () => new Promise<string>(resolve => { resolveNew = resolve; }), 1000);
    resolveOld('old'); await old;
    expect(peekFreshGet(key)).toBeUndefined();
    expect(dedupedGet(key, async () => 'unwanted', 1000)).toBe(fresh);
    resolveNew('new'); await fresh;
    expect(peekFreshGet(key)).toBe('new');
  });
});

it('evicts the least recently used fresh entry rather than a frequently accessed one', async () => {
  for (let i = 0; i < 80; i++) await dedupedGet(`key-${i}`, async () => i, 60_000);
  expect(peekFreshGet('key-0')).toBe(0);
  await dedupedGet('key-80', async () => 80, 60_000);
  expect(peekFreshGet('key-0')).toBe(0);
  expect(peekFreshGet('key-1')).toBeUndefined();
});

it('removes expired entries before evicting fresh entries', async () => {
  vi.useFakeTimers();
  await dedupedGet('fresh', async () => 'fresh', 60_000);
  for (let i = 0; i < 79; i++) await dedupedGet(`old-${i}`, async () => i, 10);
  vi.advanceTimersByTime(11);
  await dedupedGet('new', async () => 'new', 60_000);
  expect(peekFreshGet('fresh')).toBe('fresh');
  expect(peekFreshGet('new')).toBe('new');
});
