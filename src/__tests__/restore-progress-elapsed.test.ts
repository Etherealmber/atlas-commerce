import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { restoreElapsedSeconds } from '../lib/restoreProgress';

it('uses server start time or a local fallback and never projects an ETA', () => {
  const start = Date.parse('2026-01-01T00:00:00Z');
  expect(restoreElapsedSeconds('2026-01-01T00:00:00Z', start + 5000, start + 12400)).toBe(12);
  expect(restoreElapsedSeconds('invalid', start, start + 2100)).toBe(2);
  expect(restoreElapsedSeconds(null, 0, start)).toBeNull();
  expect(restoreElapsedSeconds('2026-01-01T00:00:00Z', 0, start - 1000)).toBe(0);
});


it('replaces stale import progress before starting the local elapsed timer', () => {
  const source = readFileSync('src/pages/Settings.tsx', 'utf8');
  const start = source.indexOf('Importer un fichier');
  const end = source.indexOf("setRestoreMsg('Lecture du fichier…')", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const importStart = source.slice(start, end);
  const freshJob = "setRestoreJob({ status: 'running', progress: 0, message: 'Lecture du fichier…' })";
  expect(importStart).toContain(freshJob);
  expect(importStart.indexOf(freshJob)).toBeLessThan(importStart.indexOf('setOpStartedAt(Date.now())'));
  expect(importStart.indexOf(freshJob)).toBeLessThan(importStart.indexOf('setRestoreBusy(true)'));
  expect(importStart.indexOf('setOpStartedAt(Date.now())')).toBeGreaterThan(-1);
  expect(importStart.indexOf('setRestoreBusy(true)')).toBeGreaterThan(-1);
  // Until a new server job arrives the replacement has no started_at, so the
  // elapsed display uses the fresh local timestamp, not the previous job's.
  const now = Date.parse('2026-01-01T00:00:10Z');
  expect(restoreElapsedSeconds(undefined, now, now + 2100)).toBe(2);
  expect(restoreElapsedSeconds('2026-01-01T00:00:00Z', now, now + 2100)).toBe(12);
});
