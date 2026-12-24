/**
 * Shared online/offline state. Browser connectivity and desktop proxy errors
 * both update the same state, and both emit the standard `online` / `offline`
 * window events so the OfflineBanner and queue gating react the same way.
 */
let proxyOffline = false;
let listening = false;

function emit(name: 'online' | 'offline'): void {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(name));
  } catch { /* test / SSR */ }
}

function ensureListeners(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('offline', () => { proxyOffline = true; });
  window.addEventListener('online', () => { proxyOffline = false; });
}

/** True only when the browser is online and no desktop proxy error is active. */
export function isOnline(): boolean {
  ensureListeners();
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  return !proxyOffline;
}

/** Mark a desktop proxy transport failure and emit `offline` once. */
export function noteProxyOffline(): void {
  ensureListeners();
  if (proxyOffline) return;
  proxyOffline = true;
  emit('offline');
}

/** Clear the desktop proxy offline state after a successful response. */
export function noteProxyOnline(): void {
  ensureListeners();
  if (!proxyOffline) return;
  proxyOffline = false;
  emit('online');
}

/** Test helper: reset the proxy override without emitting events. */
export function resetNetworkStatusForTests(): void {
  proxyOffline = false;
}
