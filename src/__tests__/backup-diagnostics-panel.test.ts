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
  const encodedJson = html.match(/<pre>([\s\S]*?)<\/pre>/)?.[1];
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
