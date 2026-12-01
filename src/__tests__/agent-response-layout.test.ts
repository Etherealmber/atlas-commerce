import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('constrains the message and scopes horizontal scrolling to the table', () => {
  const css = readFileSync('src/styles/dark-force.css', 'utf8');
  expect(css).toMatch(/\.atlas-agent-msg\.assistant\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0/s);
  expect(css).toMatch(/\.agent-markdown-table-scroll\s*\{[^}]*max-width:\s*100%;\s*overflow-x:\s*auto/s);
  expect(css).toMatch(/\.agent-markdown-table-scroll table\s*\{[^}]*display:\s*table/s);
  expect(css).toMatch(/\.layout\.layout--focus\s*\{[^}]*padding-right:\s*var\(--atlas-agent-w/s);
});

it('isolates the dark Agent composer and makes header icons explicitly legible', () => {
  const css = readFileSync('src/styles/dark-force.css', 'utf8');
  expect(css).toMatch(/agent-head-actions button:is\(\.atlas-agent-iconbtn, \.atlas-agent-close\)[^{]*svg\s*\{[^}]*stroke:\s*#e4e4e7\s*!important/s);
  expect(css).toMatch(/textarea\.prompt-bar__input:not\(#agent-contrast-a\)[^{]*\{[^}]*border:\s*0\s*!important;[^}]*box-shadow:\s*none\s*!important/s);
  expect(css).toMatch(/textarea\.prompt-bar__input::placeholder\s*\{[^}]*#b4b4bd/s);
  expect(css).toMatch(/button\.prompt-bar__send:disabled:not\(#agent-contrast-a\)/);
});
