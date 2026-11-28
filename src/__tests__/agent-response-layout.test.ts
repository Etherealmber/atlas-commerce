import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('constrains the message and scopes horizontal scrolling to the table', () => {
  const css = readFileSync('src/styles/dark-force.css', 'utf8');
  expect(css).toMatch(/\.atlas-agent-msg\.assistant\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0/s);
  expect(css).toMatch(/\.agent-markdown-table-scroll\s*\{[^}]*max-width:\s*100%;\s*overflow-x:\s*auto/s);
  expect(css).toMatch(/\.agent-markdown-table-scroll table\s*\{[^}]*display:\s*table/s);
  expect(css).toMatch(/\.layout\.layout--focus\s*\{[^}]*padding-right:\s*var\(--atlas-agent-w/s);
});
