import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('Settings control pairs share a fixed height', () => {
  it('keeps the month picker and export buttons at 50px, including phone layouts', () => {
    const css = read('src/styles/controls.css');
    expect(css).toMatch(/settings-month-pack-actions > \.form-row \.ac-dp-trigger[^{}]*\{[^}]*height: 50px !important;[^}]*min-height: 50px !important;[^}]*max-height: 50px !important;/s);
    expect(css).toMatch(/settings-month-pack-actions > button[^{}]*\{[^}]*height: 50px !important;[^}]*min-height: 50px !important;[^}]*max-height: 50px !important;/s);
  });

  it('matches the backup restore select to its 40px action buttons', () => {
    const css = read('src/components/settings/backup-panel.css');
    expect(css).toMatch(/bk-restore-row > select[^{}]*\{[^}]*height: 40px !important;[^}]*min-height: 40px !important;[^}]*max-height: 40px !important;/s);
    expect(css).toMatch(/bk-restore-row > button[^{}]*\{[^}]*min-height: 40px !important;[^}]*height: 40px !important;[^}]*max-height: 40px !important;/s);
  });

  it('uses a consistent height within Settings action groups', () => {
    expect(read('src/components/settings/github-reports.css')).toMatch(/ghr-actions > button[^{}]*\{[^}]*height: 40px !important;[^}]*min-height: 40px !important;[^}]*max-height: 40px !important;/s);
    expect(read('src/App.css')).toMatch(/\.qr-login-actions button \{[^}]*height: 44px !important;[^}]*min-height: 44px !important;[^}]*max-height: 44px !important;/s);
    expect(read('src/styles/shell.css')).toMatch(/\.catalog-dialog-actions > button \{[^}]*height: 40px !important;[^}]*min-height: 40px !important;[^}]*max-height: 40px !important;/s);
  });
});
