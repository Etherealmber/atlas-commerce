import { expect, it } from 'vitest';
import { describeRestoreFailure } from '../lib/restoreFeedback';

it('identifies common restore failures without inventing a specific cause for a transaction failure', () => {
  expect(describeRestoreFailure({ error: 'RESTORE_SECURITY_TABLE_BLOCKED' })).toContain('RESTORE_SECURITY_TABLE_BLOCKED');
  expect(describeRestoreFailure({ error: 'RESTORE_SECURITY_TABLE_BLOCKED' })).toContain('données métier');
  expect(describeRestoreFailure({ error: 'RESTORE_FOREIGN_KEY_CONSTRAINT' })).toContain('relation incompatible');
  expect(describeRestoreFailure({ error: 'RESTORE_BATCH_FAILED' })).toContain('contrôle de sécurité ou une contrainte');
  expect(describeRestoreFailure({ error: '<script>', message: 'Indisponible' })).toBe('Indisponible');
});
