/** Elapsed wall-clock time, never an estimated completion time. */
export function restoreElapsedSeconds(startedAt: unknown, fallbackMs: number, nowMs: number): number | null {
  const serverMs = typeof startedAt === 'string' ? Date.parse(startedAt) : NaN;
  const start = Number.isFinite(serverMs) ? serverMs : fallbackMs;
  return Number.isFinite(start) && start > 0 && Number.isFinite(nowMs) ? Math.max(0, Math.floor((nowMs - start) / 1000)) : null;
}
