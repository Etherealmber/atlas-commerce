import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('uses square selection checkboxes across the app without changing real switches', () => {
  const css = readFileSync('src/styles/controls.css', 'utf8');
  const selection = 'input[type="checkbox"]:not([role="switch"]):not(.atlas-remember-input):not(.pc-check-input):not(.sr-only):not(.visually-hidden):not(#ctl-g):not(#ctl-h)';
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1].includes(selection));
  const base = rules.find(m => m[1].trim().endsWith(selection));
  expect(base?.[2]).toContain('width: 20px !important');
  expect(base?.[2]).toContain('height: 20px !important');
  expect(base?.[2]).toContain('border-radius: 6px !important');
  expect(css).not.toContain('Compact toggle-shaped checkboxes');
  expect(css).toContain('input.atlas-switch[type="checkbox"][role="switch"]');
  expect(css).toContain('.pc-check-box:not(#pc-a):not(#ctl-g):not(#ctl-h)');
  expect(css).toContain(':indeterminate');
  expect(css).toContain('forced-colors: active');
  expect(css).toContain('prefers-reduced-motion: reduce');
});
