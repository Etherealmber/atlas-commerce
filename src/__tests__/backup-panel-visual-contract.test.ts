import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps the backup workspace responsive, keyboard-visible and motion-aware', () => {
  const css = readFileSync('src/components/settings/backup-panel.css', 'utf8');
  expect(css).toContain('.bk-panel .bk-restore-scope');
  expect(css).toContain(':focus-visible');
  expect(css).toContain('@container (max-width: 420px)');
  expect(css).toContain('prefers-reduced-motion: reduce');
  expect(css).toContain('html[data-theme="dark"] .bk-panel');
});
