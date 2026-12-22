import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

type ReloadStorage = Pick<Storage, 'getItem' | 'setItem'>;

const CHUNK_RELOAD_KEY = 'atlas-chunk-reload';
const CHUNK_RELOAD_COUNT_KEY = 'atlas-chunk-reload-count';
const CHUNK_RELOAD_SESSION_LIMIT = 2;
export const CHUNK_RELOAD_COOLDOWN_MS = 60_000;
export const CHUNK_RELOAD_FALLBACK_MS = 5_000;

/** Permit one automatic refresh per minute, so a persistently missing chunk
 * cannot trap a tab in an endless reload loop. */
export function shouldReloadAfterChunkFailure(
  storage: ReloadStorage,
  now = Date.now(),
): boolean {
  try {
    const count = Number(storage.getItem(CHUNK_RELOAD_COUNT_KEY)) || 0;
    if (count >= CHUNK_RELOAD_SESSION_LIMIT) return false;
    const previous = Number(storage.getItem(CHUNK_RELOAD_KEY));
    if (Number.isFinite(previous) && previous > 0 && now - previous < CHUNK_RELOAD_COOLDOWN_MS) return false;
    storage.setItem(CHUNK_RELOAD_KEY, String(now));
    storage.setItem(CHUNK_RELOAD_COUNT_KEY, String(count + 1));
    return true;
  } catch {
    // Storage can be unavailable in private mode or a restricted WebView.
    return false;
  }
}

/** Refresh after a stale-hash import failure; if navigation never starts,
 * reject the original chunk error after a bounded delay. */
export function withChunkReload<T>(
  load: () => Promise<T>,
  storage?: ReloadStorage,
  reload?: () => void,
): Promise<T> {
  return Promise.resolve().then(load).catch(error => {
    const message = String(error?.message || error || '');
    if (!/loading chunk|dynamically imported module|importing a module script|failed to fetch module/i.test(message) && error?.name !== 'ChunkLoadError') throw error;
    try {
      const currentStorage = storage || (typeof window !== 'undefined' ? window.sessionStorage : undefined);
      if (currentStorage && shouldReloadAfterChunkFailure(currentStorage)) {
        if (reload) reload();
        else if (typeof window !== 'undefined') window.location.reload();
        return new Promise<T>((_resolve, reject) => {
          setTimeout(() => reject(error), CHUNK_RELOAD_FALLBACK_MS);
        });
      }
    } catch { /* show the original import error if recovery is unavailable */ }
    throw error;
  });
}

export function lazyRetry<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(() => withChunkReload(load));
}
