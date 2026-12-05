// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { buildAgentConversationZip } from '../lib/agentConversationZip';
import { collectPreviewImageReferences } from '../lib/agentPreviewImageExport';

it('exports saved tool outcomes, safe Markdown, RTL text, and offline search', () => {
  const input = [{ role: 'user', text: 'مرحبا بالعالم' }, { role: 'assistant', reasoning: 'saved reasoning <script>no</script>', progress: { requested_effort: 'low', events: [{ kind: 'preparing', ms: 0 }, { kind: 'tool_ok', name: 'search_products', ms: 120 }, { kind: 'completed', ms: 200 }] }, text: '**bold**\n\n[link](https://example.com)\n\n<script>alert(1)</script>', tools: [{ name: 'search_products', ok: true, data: { secret: 'MUST_NOT_EXPORT' } }, { name: 'web_search', ok: false }, { name: '<script>' }] }];
  const selected = collectPreviewImageReferences(input, true);
  const archive = unzipSync(buildAgentConversationZip(selected.messages, []));
  const html = strFromU8(archive['conversation.html']);
  expect(html).toContain('<strong>bold</strong>'); expect(html).toContain('href="https://example.com"');
  expect(html).toContain('مرحبا بالعالم'); expect(html).toContain('dir="auto"');
  expect(html).toContain('search products — Terminé'); expect(html).toContain('web search — Échec');
  expect(html).not.toContain('MUST_NOT_EXPORT'); expect(html).not.toContain('<script>alert(1)</script>');
  expect(html).toContain('Progression enregistrée'); expect(html).toContain('Outil terminé : search products'); expect(html).toContain('0.2 s');
  expect(html).toContain('saved reasoning &lt;script&gt;no&lt;/script&gt;'); expect(html).not.toContain('<script>no</script>'); expect(html).toContain('role="search"');
  expect(strFromU8(archive['viewer.js'])).toContain('row.hidden=!match');
});

it('filters the exported conversation using its offline search script', () => {
  const archive = unzipSync(buildAgentConversationZip([{ role: 'user', text: 'أهلا بالعالم' }, { role: 'assistant', text: 'Bonjour' }]));
  const doc = new DOMParser().parseFromString(strFromU8(archive['conversation.html']), 'text/html');
  new Function('document', strFromU8(archive['viewer.js']))(doc);
  const input = doc.querySelector<HTMLInputElement>('#search')!;
  input.value = 'العالم'; input.dispatchEvent(new Event('input'));
  const rows = [...doc.querySelectorAll('article')];
  expect(rows[0].hidden).toBe(false); expect(rows[1].hidden).toBe(true);
  expect(doc.querySelector('#status')?.textContent).toBe('1 / 2');
  input.value = ''; input.dispatchEvent(new Event('input'));
  expect(rows.every(row => !row.hidden)).toBe(true);
});
