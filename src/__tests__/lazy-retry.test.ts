import { expect, it, vi } from 'vitest';
import { CHUNK_RELOAD_COOLDOWN_MS, shouldReloadAfterChunkFailure, withChunkReload } from '../lib/lazyRetry';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

it('reloads once for a failed dynamic import, then surfaces a persistent failure', async () => {
  const storage = memoryStorage();
  const reload = vi.fn();
  const error = new TypeError('Failed to fetch dynamically imported module');
  // The first result stays pending because a real browser is navigating away.
  void withChunkReload(() => Promise.reject(error), storage, reload);
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());

  const recordedAt = Number(storage.getItem('atlas-chunk-reload'));
  expect(recordedAt).toBeGreaterThanOrEqual(0);
  expect(recordedAt).toBeLessThanOrEqual(Date.now());
  await expect(withChunkReload(() => Promise.reject(error), storage, reload)).rejects.toBe(error);
  expect(reload).toHaveBeenCalledOnce();
});

it('re-arms chunk recovery after the cooldown expires', () => {
  const storage = memoryStorage();
  expect(shouldReloadAfterChunkFailure(storage, 100)).toBe(true);
  expect(shouldReloadAfterChunkFailure(storage, 101)).toBe(false);
  expect(shouldReloadAfterChunkFailure(storage, 100 + CHUNK_RELOAD_COOLDOWN_MS)).toBe(true);
});
