import { expect, it } from 'vitest';
import { assertRestoreBatchSucceeded, restoreBatchFailure } from '../lib/restoreAtomicReplacement';

it('maps structured D1 batch diagnostics to fixed restore codes without exposing detail', () => {
  const error = restoreBatchFailure({
    success: false,
    error: { message: 'FOREIGN KEY constraint failed for private row 42' },
  });
  expect(error.message).toBe('RESTORE_FOREIGN_KEY_CONSTRAINT');
  expect(error.message).not.toContain('private row');
  expect(restoreBatchFailure(new Error('SQLITE_CONSTRAINT_FOREIGNKEY: private value')).message).toBe('RESTORE_FOREIGN_KEY_CONSTRAINT');
  expect(() => assertRestoreBatchSucceeded([
    { success: false, error: { message: 'FOREIGN KEY constraint failed for private row 42' } },
  ], 1)).toThrow('RESTORE_FOREIGN_KEY_CONSTRAINT');

  expect(() => assertRestoreBatchSucceeded([
    { success: true },
    { success: false, error: 'RESTORE_BATCH_FAILED' },
  ], 2)).toThrow('RESTORE_BATCH_FAILED');
  expect(() => assertRestoreBatchSucceeded([{ success: false }], 1)).toThrow('RESTORE_BATCH_FAILED');
  expect(() => assertRestoreBatchSucceeded([], 1)).toThrow('RESTORE_BATCH_FAILED');
  for (const malformed of [null, {}, { success: 'true' }, 'ok']) {
    expect(() => assertRestoreBatchSucceeded([malformed], 1)).toThrow('RESTORE_BATCH_FAILED');
  }
  expect(() => assertRestoreBatchSucceeded([{ success: true }], 1)).not.toThrow();
});
