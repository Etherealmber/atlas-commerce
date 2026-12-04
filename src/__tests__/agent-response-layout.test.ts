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

it('insets actual Markdown list markers and spaces prose in desktop and mobile bubbles', () => {
  const css = readFileSync('src/styles/dark-force.css', 'utf8');
  expect(css).toMatch(/\.atlas-agent-panel \.agent-markdown :is\(ul, ol\),\s*html\.phone-shell body \.ph-agent-bubble\.assistant \.agent-markdown :is\(ul, ol\)\s*\{[^}]*padding-inline-start:\s*1\.65em;[^}]*list-style-position:\s*outside/s);
  expect(css).toMatch(/\.agent-markdown li\s*\{[^}]*padding-inline-start:\s*\.15em;[^}]*margin-block:\s*\.2em/s);
  expect(css).toMatch(/\.agent-markdown > p\s*\{\s*margin:\s*\.55em 0/s);
});

it('keeps the composer outside the sole conversation scroll region', () => {
  const css = readFileSync('src/styles/atlas-agent-workspace.css', 'utf8');
  expect(css).toMatch(/\.atlas-agent-panel > \.atlas-agent-main\s*\{[^}]*min-height:\s*0;[^}]*overflow:\s*hidden/s);
  expect(css).toMatch(/\.atlas-agent-main > \.atlas-agent-body\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto/s);
  expect(css).toMatch(/\.atlas-agent-main > \.atlas-agent-foot\s*\{\s*flex:\s*0 0 auto/s);
});
