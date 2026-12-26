import { useEffect, useState } from 'react';
import { isStrictOfflineMode } from './offlineMode';

/** Prefer the current time returned by our Cloudflare Worker, not the device clock.
 * A monotonic timer advances between syncs; offline clients use their device time. */
export async function readServerClock(signal?: AbortSignal): Promise<() => Date> {
  if (isStrictOfflineMode()) throw new Error('Server clock unavailable offline');
  const started = performance.now();
  const response = await fetch('/api/health', { cache: 'no-store', signal });
  if (!response.ok) throw new Error('Server clock unavailable');
  const body: unknown = await response.json();
  const value = (body as { data?: { time?: unknown } })?.data?.time;
  const serverTime = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(serverTime)) throw new Error('Invalid server clock');
  const received = performance.now();
  const epoch = serverTime + (received - started) / 2;
  return () => new Date(epoch + (performance.now() - received));
}

export function useReleaseNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let active = true;
    let current = () => new Date();
    let controller: AbortController | undefined;
    const sync = () => {
      if (isStrictOfflineMode()) return;
      controller?.abort();
      controller = new AbortController();
      void readServerClock(controller.signal).then(clock => {
        if (active) { current = clock; setNow(current()); }
      }).catch(() => { /* offline: retain the last server clock, or use device time */ });
    };
    sync();
    const tick = window.setInterval(() => setNow(current()), 60_000);
    const refresh = window.setInterval(sync, 300_000);
    return () => { active = false; controller?.abort(); window.clearInterval(tick); window.clearInterval(refresh); };
  }, []);
  return now;
}
