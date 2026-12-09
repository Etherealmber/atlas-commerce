import { expect, it, vi } from 'vitest';
vi.mock('../lib/crashReporter', () => ({ reportCrash: vi.fn() }));
import { reportCrash } from '../lib/crashReporter';
import { reportBackupDiagnostic } from '../lib/backupDiagnostics';

it('reports only fixed operational failure codes without job or backup data', () => {
  reportBackupDiagnostic('restore', 'RESTORE_BATCH_FAILED');
  reportBackupDiagnostic('cron');
  reportBackupDiagnostic('restore', 'RESTORE_SECURITY_TABLE_BLOCKED');
  reportBackupDiagnostic('restore', 'RESTORE_BATCH_FAILED private path or secret');
  expect(reportCrash).toHaveBeenCalledTimes(2);
  const calls = vi.mocked(reportCrash).mock.calls;
  expect(calls[0][0]).toMatchObject({ message: 'Database backup diagnostic: RESTORE_BATCH_FAILED', stack: '' });
  expect(calls[1][0]).toMatchObject({ message: 'Database backup diagnostic: BACKUP_SCHEDULED_JOB_FAILED', stack: '' });
  expect(JSON.stringify(calls)).not.toContain('private path or secret');
});
