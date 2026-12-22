import { expect, it, vi } from 'vitest';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_FALLBACK_MS,
  shouldReloadAfterChunkFailure,
  withChunkReload,
} from '../lib/lazyRetry';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

it('requests one reload, then rejects the original error if navigation is cancelled', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  try {
    const storage = memoryStorage();
    const reload = vi.fn();
    const error = new TypeError('Failed to fetch dynamically imported module');
    const pending = withChunkReload(() => Promise.reject(error), storage, reload);
    let settled = false;
    void pending.then(() => { settled = true; }, () => { settled = true; });
    const originalErrorRejection = expect(pending).rejects.toBe(error);

    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledOnce();
    const recordedAt = Number(storage.getItem('atlas-chunk-reload'));
    expect(recordedAt).toBeGreaterThan(0);
    expect(recordedAt).toBeLessThanOrEqual(Date.now());

    await vi.advanceTimersByTimeAsync(CHUNK_RELOAD_FALLBACK_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await originalErrorRejection;
    expect(settled).toBe(true);

    await expect(withChunkReload(() => Promise.reject(error), storage, reload)).rejects.toBe(error);
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('re-arms chunk recovery after the cooldown expires', () => {
  const storage = memoryStorage();
  expect(shouldReloadAfterChunkFailure(storage, 100)).toBe(true);
  expect(shouldReloadAfterChunkFailure(storage, 101)).toBe(false);
  expect(shouldReloadAfterChunkFailure(storage, 100 + CHUNK_RELOAD_COOLDOWN_MS)).toBe(true);
});

it('caps automatic stale-chunk reloads per tab even after repeated cooldowns', () => {
  const storage = memoryStorage();
  expect(shouldReloadAfterChunkFailure(storage, 100)).toBe(true);
  expect(shouldReloadAfterChunkFailure(storage, 100 + CHUNK_RELOAD_COOLDOWN_MS)).toBe(true);
  expect(shouldReloadAfterChunkFailure(storage, 100 + 2 * CHUNK_RELOAD_COOLDOWN_MS)).toBe(false);
});

it('does not reload for unrelated module initialization errors', async () => {
  const storage = memoryStorage(); const reload = vi.fn(); const error = new Error('unexpected application error');
  await expect(withChunkReload(() => Promise.reject(error), storage, reload)).rejects.toBe(error);
  expect(reload).not.toHaveBeenCalled();
});
