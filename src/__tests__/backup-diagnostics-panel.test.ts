import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import BackupDiagnosticsPanel from '../components/settings/BackupDiagnosticsPanel';

function renderDiagnostic(historyStatus: 'ready' | 'error') {
  const html = renderToStaticMarkup(createElement(BackupDiagnosticsPanel, {
    cronJob: null,
    cronStatus: 'ready',
    history: [],
    historyStatus,
    historyTruncated: false,
    r2Items: [],
    r2Status: 'ready',
    r2Truncated: false,
    r2Total: 0,
    onRefresh: () => {},
  }));
  const preStart = html.indexOf('<pre>');
  const preEnd = preStart < 0 ? -1 : html.indexOf('</pre>', preStart);
  const encodedJson = preStart >= 0 && preEnd >= 0 ? html.slice(preStart + 5, preEnd) : null;
  if (!encodedJson) throw new Error('Sanitized diagnostic JSON is missing');
  const json = encodedJson
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
  return { html, diagnostic: JSON.parse(json) as { history: { status: string; runs: unknown[] | null } } };
}

it('represents unavailable history as unknown, not a successful empty history', () => {
  const { html, diagnostic } = renderDiagnostic('error');
  expect(diagnostic.history).toMatchObject({ status: 'error', runs: null });
  expect(html).toContain('Historique indisponible.');
});

it('keeps an actually empty, successfully loaded history as an empty list', () => {
  const { diagnostic } = renderDiagnostic('ready');
  expect(diagnostic.history).toMatchObject({ status: 'ready', runs: [] });
});

it('re-sanitizes untrusted failure reasons before rendering or exporting the diagnostic', () => {
  const unsafeReason = 'D1 rejected query: private schema and token';
  const html = renderToStaticMarkup(createElement(BackupDiagnosticsPanel, {
    cronJob: {
      id: 'cron-safe-test', status: 'failed', queued_at: null, started_at: null, finished_at: null,
      attempts: 1, skipped: false, snapshot_written: false, bytes: null, changed_tables: null,
      failure_code: 'BACKUP_DATABASE_SNAPSHOT_FAILED', failure_stage: 'database_snapshot',
      failure_reason: unsafeReason,
      failure_detail: { operation: 'table_read', table: 'ip_reputation; private schema and token', database_error_code: 'SQLITE_ERROR' },
      skip_reason: null,
    },
    cronStatus: 'ready', history: [], historyStatus: 'ready', historyTruncated: false,
    r2Items: [], r2Status: 'ready', r2Truncated: false, r2Total: 0, onRefresh: () => {},
  }));
  const preStart = html.indexOf('<pre>');
  const preEnd = preStart < 0 ? -1 : html.indexOf('</pre>', preStart);
  const encodedJson = preStart >= 0 && preEnd >= 0 ? html.slice(preStart + 5, preEnd) : null;
  if (!encodedJson) throw new Error('Sanitized diagnostic JSON is missing');
  const json = encodedJson.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
  const diagnostic = JSON.parse(json) as any;
  expect(diagnostic.cron_job.failure_reason).toBeNull();
  expect(diagnostic.cron_job.failure_detail).toBeNull();
  expect(html).not.toContain(unsafeReason);
  expect(html).toContain('Cause assainie');
});

it('displays and exports only allowlisted database read context', () => {
  const html = renderToStaticMarkup(createElement(BackupDiagnosticsPanel, {
    cronJob: {
      id: 'cron-safe-detail', status: 'failed', queued_at: null, started_at: null, finished_at: null,
      attempts: 1, skipped: false, snapshot_written: false, bytes: null, changed_tables: null,
      failure_code: 'BACKUP_DATABASE_SNAPSHOT_FAILED', failure_stage: 'database_snapshot',
      failure_reason: 'database_read_failed',
      failure_detail: { operation: 'table_read', table: 'ip_reputation', database_error_code: 'SQLITE_ERROR' },
      skip_reason: null,
    },
    cronStatus: 'ready', history: [], historyStatus: 'ready', historyTruncated: false,
    r2Items: [], r2Status: 'ready', r2Truncated: false, r2Total: 0, onRefresh: () => {},
  }));
  expect(html).toContain('table_read · ip_reputation · SQLITE_ERROR');
  expect(html).toMatch(/&quot;failure_detail&quot;\s*:\s*\{\s*&quot;operation&quot;\s*:\s*&quot;table_read&quot;/);
  expect(html).not.toContain('private schema');
});

it('serializes unknown R2/loading collections as null instead of empty successes', () => {
  const html = renderToStaticMarkup(createElement(BackupDiagnosticsPanel, {
    cronJob: null,
    cronStatus: 'loading',
    history: [],
    historyStatus: 'loading',
    historyTruncated: false,
    r2Items: [],
    r2Status: 'loading',
    r2Truncated: false,
    r2Total: 0,
    onRefresh: () => {},
  }));
  const preStart = html.indexOf('<pre>');
  const preEnd = preStart < 0 ? -1 : html.indexOf('</pre>', preStart);
  const encodedJson = preStart >= 0 && preEnd >= 0 ? html.slice(preStart + 5, preEnd) : null;
  if (!encodedJson) throw new Error('Sanitized diagnostic JSON is missing');
  const json = encodedJson.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
  const diagnostic = JSON.parse(json) as any;
  expect(diagnostic.history).toMatchObject({ status: 'loading', truncated: null, runs: null });
  expect(diagnostic.r2).toMatchObject({ listing_status: 'loading', truncated: null, total: null, recent_snapshots: null });
  expect(html).toContain('Lecture de la liste R2');
});
