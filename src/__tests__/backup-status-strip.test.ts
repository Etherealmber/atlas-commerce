// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import BackupStatusStrip from '../components/settings/BackupStatusStrip';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe('backup status strip (v0.9.3 backup page redesign)', () => {
  it('summarises the already-loaded R2 listing without any request', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const fetchSpy = vi.fn(); vi.stubGlobal('fetch', fetchSpy);
    const now = Date.parse('2026-10-20T12:00:00Z');
    const list = [
      { key: 'backups/latest.abk', size: 1834567, uploaded: '2026-10-20T09:00:00Z' },
      { key: 'backups/30m/atlas-2026-10-19T12-00-00.abk', size: 1800000, uploaded: null },
      { key: 'backups/30m/atlas-2026-10-19T00-00-00.abk', size: 1800000, uploaded: null },
    ];
    const host = document.createElement('div'); document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(React.createElement(BackupStatusStrip, { list, now })));
    expect(host.textContent).toContain('il y a 3 h');
    expect(host.textContent).toContain('1,7 Mo');
    expect(host.textContent).toContain('Points de restauration2');
    expect(host.querySelector('.bk-dot--ok')).not.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    await act(async () => root.render(React.createElement(BackupStatusStrip, { list: [], now })));
    expect(host.textContent).toContain('Aucune');
    await act(async () => root.unmount());
  });
  it('distinguishes an unavailable listing from an empty list and warns about old backups', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
    const list = [{ key: 'backups/latest.abk', uploaded: '2026-10-17T00:00:00Z' }];
    const makeCronJob = (status: 'failed' | 'ok', finished_at: string | null, skipped: boolean | null) => ({
      id: 'cron-test', status, queued_at: '2026-10-20T11:50:00Z', started_at: '2026-10-20T11:51:00Z', finished_at,
      attempts: 1, skipped, snapshot_written: null, bytes: null, changed_tables: null,
      failure_code: status === 'failed' ? 'BACKUP_SCHEDULED_JOB_FAILED' : null,
    });
    try {
      await act(async () => root.render(React.createElement(BackupStatusStrip, { list, status: 'error' })));
      expect(host.textContent).toContain('Indisponible');
      expect(host.textContent).not.toContain('Aucune sauvegarde détectée');
      await act(async () => root.render(React.createElement(BackupStatusStrip, { list, status: 'ready', now: Date.parse('2026-10-20T00:00:00Z') })));
      expect(host.querySelector('.bk-dot--warn')).toBeTruthy();
      expect(host.textContent).toContain('plus de 36 heures');
      await act(async () => root.render(React.createElement(BackupStatusStrip, { list, cronStatus: 'ready', cronJob: makeCronJob('failed', null, null) })));
      expect(host.textContent).toContain('Échec');
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('La dernière sauvegarde planifiée a échoué. Code : BACKUP_SCHEDULED_JOB_FAILED. Vérifiez le diagnostic avant de réessayer.');
      await act(async () => root.render(React.createElement(BackupStatusStrip, { list, cronStatus: 'ready', cronJob: { ...makeCronJob('failed', null, null), failure_reason: 'snapshot_row_limit' } })));
      expect(host.textContent).toContain('Limite de lignes du snapshot dépassée');
      await act(async () => root.render(React.createElement(BackupStatusStrip, { list, cronStatus: 'ready', cronJob: makeCronJob('ok', '2026-10-20T11:59:00Z', false) })));
      expect(host.textContent).toContain('Terminée');
      expect(host.querySelector('[role="alert"]')).toBeNull();
      const { MESSAGES } = await import('../i18n/messages');
      const failureMessage = MESSAGES.find(([source]) => source === 'La dernière sauvegarde planifiée a échoué. Code : {code}. Vérifiez le diagnostic avant de réessayer.');
      expect(failureMessage?.[1]).not.toBe(failureMessage?.[0]);
      expect(failureMessage?.[2]).not.toBe(failureMessage?.[0]);
      await act(async () => root.render(React.createElement(BackupStatusStrip, { list: [], status: 'ready' })));
      expect(host.textContent).toContain('Aucun snapshot détecté dans la liste complète.');
    } finally { await act(async () => root.unmount()); host.remove(); }
  });
  it('places backup management under database and never clears a running restore from the overlay', () => {
    const src = readFileSync('src/pages/Settings.tsx', 'utf8');
    const search = readFileSync('src/lib/settingsSearch.ts', 'utf8');
    expect(src).toMatch(/activeTab === 'database' && adminSettings && \(\s*<div className="ac-panel bk-panel"/);
    expect(src).toContain("activeTab !== 'database' || !(canAccessAdminSettings() || isOwner)");
    expect(src).toContain('void loadBackupList(true)');
    expect(src).toContain('Refresh the cron, history, and R2 evidence on entry');
    expect(src).toContain("previous === 'queued' || previous === 'running'");
    expect(src).toContain("disabled={restoreBusy || backupBusy || backupListStatus !== 'ready' || !selectedBackupKey}");
    expect(src).toContain('const [restoreBusinessOnly, setRestoreBusinessOnly] = useState(true)');
    expect(src).toContain('leur restauration automatique n’est pas encore prise en charge');
    expect(src).not.toContain('api.backupRestoreCancel(');
    expect(src).not.toContain('Fermer / Annuler');
    expect(search).toContain("id: 'backup', tab: 'database'");
  });

  it('shows cron status, sanitized run history, and R2 listing evidence from Settings', () => {
    const src = readFileSync('src/pages/Settings.tsx', 'utf8');
    expect(src).toContain('<BackupStatusStrip list={backupList} status={backupListStatus} truncated={backupListTruncated} total={backupListTotal} checkedAt={backupCheckedAt} cronJob={backupCronJob} cronStatus={backupStatusStatus} />');
    expect(src).toContain('<BackupDiagnosticsPanel');
    expect(src).toContain('history={backupHistory}');
    expect(src).toContain('r2Items={backupList}');
    expect(src).toContain('setBackupCronJob(cronJob)');
    for (const call of ['api.backupNow()', 'api.backupStatus()', 'api.backupHistory()', 'api.backupRestore(body)']) expect(src).toContain(call);
    const strip = readFileSync('src/components/settings/BackupStatusStrip.tsx', 'utf8');
    expect(strip).not.toMatch(/\bapi\.|fetch\(/);
    const diagnostics = readFileSync('src/components/settings/BackupDiagnosticsPanel.tsx', 'utf8');
    expect(diagnostics).toContain('Copier le diagnostic');
    expect(diagnostics).toContain('Afficher le JSON assaini');
  });
});
