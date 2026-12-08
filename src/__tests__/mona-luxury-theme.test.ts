import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('ships Mona Sans locally with its license and preserves the RTL font stack', () => {
  const css = readFileSync('src/index.css', 'utf8');
  const rtl = readFileSync('src/styles/rtl.css', 'utf8');
  const theme = readFileSync('src/styles/luxury-settings.css', 'utf8');
  for (const file of ['MonaSans-variable.woff2', 'MonaSans-variable-italic.woff2']) {
    expect(readFileSync(`public/fonts/mona-sans/${file}`).subarray(0, 4).toString()).toBe('wOF2');
    expect(css).toContain(`/fonts/mona-sans/${file}`);
  }
  expect(readFileSync('public/fonts/mona-sans/OFL.txt', 'utf8')).toContain('SIL OPEN FONT LICENSE');
  expect(css).toContain("--font: 'Mona Sans'");
  // App.css forces --font-ui with !important on the shell; it must use Mona Sans too.
  expect(readFileSync('src/App.css', 'utf8')).toContain('--font-ui: "Mona Sans"');
  expect(readFileSync('src/components/erp/atlas-tokens.css', 'utf8')).toContain("--atlas-sans: 'Mona Sans'");
  expect(readFileSync('index.html', 'utf8')).toContain('href="/fonts/mona-sans/MonaSans-variable.woff2" as="font"');
  expect(theme).toMatch(/html\[dir="rtl"\] \{[^}]*--font-ui: var\(--font\)/);
  expect(rtl).toContain('"Noto Sans Arabic"');
  expect(readFileSync('public/fonts/noto-sans-arabic/noto-sans-arabic-arabic-wght-normal.woff2').subarray(0, 4).toString()).toBe('wOF2');
  expect(readFileSync('public/fonts/noto-sans-arabic/OFL.txt', 'utf8')).toContain('SIL OPEN FONT LICENSE');
  expect(css).toContain('/fonts/noto-sans-arabic/noto-sans-arabic-arabic-wght-normal.woff2');
  expect(theme).toContain('html[dir="rtl"] .settings-main');
  expect(theme).toContain(':focus-visible');
});
