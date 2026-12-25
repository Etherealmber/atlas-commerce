import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps report and export actions direct and wrapping without an ellipsis button', () => {
  const reports = readFileSync('src/pages/Reports.tsx', 'utf8');
  expect(reports).not.toContain('RowActionsMenu');
  expect(reports).toContain('Employés et paie PDF');
  expect(reports).toContain("openHtmlReport('/api/reports/employees')");

  const balance = readFileSync('src/pages/Balance.tsx', 'utf8');
  expect(balance).not.toContain('RowActionsMenu');
  for (const label of ['Dettes', 'Employés &amp; paie', 'Tous les rapports', 'Situation client', 'Excel CSV', 'Paiements CSV']) {
    expect(balance).toContain(label);
  }

  const css = readFileSync('src/styles/desktop-host.css', 'utf8');
  expect(css).toMatch(/\.top-page-actions[^{]*\{[^}]*flex-wrap:\s*wrap/s);
  expect(css).toMatch(/\.bal-reports-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit/s);
});

it('owns the native desktop rail styling and keeps the floating dock visible', () => {
  const css = readFileSync('src/styles/desktop-host.css', 'utf8');
  expect(css).toContain('top: 50% !important;');
  expect(css).toContain('transform: translateY(-50%) !important;');
  expect(css).toContain('max-height: calc(100vh - 96px) !important;');
  expect(css).toContain('overflow-y: auto !important;');
  expect(css).toMatch(/aside\.sidebar\.ac-sidebar > \.logo[\s\S]*?display:\s*none/s);
  expect(css).toContain('sidebar-settings-nav');
  expect(css).toMatch(/html\.atlas-native-shell \.ac-desktop-dock[\s\S]*?display:\s*flex !important/s);
  expect(css).not.toMatch(/\.ac-desktop-dock[^{]*\{[^}]*display:\s*none/s);
});
