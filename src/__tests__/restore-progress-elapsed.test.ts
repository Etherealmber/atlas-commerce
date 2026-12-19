import { expect, it } from 'vitest';
import { restoreElapsedSeconds } from '../lib/restoreProgress';

it('uses server start time or a local fallback and never projects an ETA', () => {
  const start = Date.parse('2026-01-01T00:00:00Z');
  expect(restoreElapsedSeconds('2026-01-01T00:00:00Z', start + 5000, start + 12400)).toBe(12);
  expect(restoreElapsedSeconds('invalid', start, start + 2100)).toBe(2);
  expect(restoreElapsedSeconds(null, 0, start)).toBeNull();
  expect(restoreElapsedSeconds('2026-01-01T00:00:00Z', 0, start - 1000)).toBe(0);
});
