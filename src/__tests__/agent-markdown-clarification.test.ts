// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AgentMarkdown } from '../components/agent/AgentMarkdown';
import { AgentClarification, clarificationText, isStreamingClarification, parseClarification } from '../components/agent/AgentClarification';

it('renders GFM tables, safe links and literal line-break markers without executing HTML', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const el = document.createElement('div'); const root = createRoot(el);
  await act(async () => root.render(createElement(AgentMarkdown, { text: '| Nom | Détail |\n| --- | --- |\n| **Stock** | Un<br>Deux |\n\n[Factures](/invoices) [mal](javascript:alert(1))\n\n<script>alert(1)</script> ![x](https://example.com/x.png)' })));
  expect(el.querySelector('table')).not.toBeNull();
  const region = el.querySelector('[role=region]')!;
  expect(region.getAttribute('tabindex')).toBe('0');
  expect(region.getAttribute('aria-label')).toContain('Tableau');
  expect(region.querySelector('table')).not.toBeNull();
  expect(el.querySelector('strong')?.textContent).toBe('Stock');
  expect(el.textContent).toContain('Un · Deux');
  expect(el.querySelector('a')?.getAttribute('href')).toBe('/invoices');
  expect(el.querySelector('a[href^="javascript:"]')).toBeNull();
  expect(el.querySelector('script, img')).toBeNull();
  await act(async () => root.unmount());
});

it('only shows valid opt-in questions and submits a selected answer explicitly', async () => {
  const invalid = '```atlas-clarification\n{"question":"Test","options":["Un"]}\n```';
  expect(parseClarification(invalid).text).toBe(invalid);
  expect(parseClarification(invalid).question).toBeNull();
  const parsed = parseClarification('Pour préciser :\n```atlas-clarification\n{"question":"Quelle page ?","options":["Factures","Devis"]}\n```');
  expect(parsed.text).toBe('Pour préciser :');
  const el = document.createElement('div'); const root = createRoot(el); const submit = vi.fn();
  await act(async () => root.render(createElement(AgentClarification, { question: parsed.question!, disabled: false, onSubmit: submit })));
  expect(submit).not.toHaveBeenCalled();
  await act(async () => (el.querySelector('input[type=radio]') as HTMLInputElement).click());
  await act(async () => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(submit).toHaveBeenCalledWith('Factures');
  expect(submit).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});

it('renders response paragraphs and native lists for the Agent bubble', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const el = document.createElement('div'); const root = createRoot(el);
  await act(async () => root.render(createElement(AgentMarkdown, { text: 'Aucune action mobile en attente.\n\n- Total : 0\n- Par type : aucun\n\nVous pouvez vérifier les devis.' })));
  expect(el.querySelectorAll('.agent-markdown > p')).toHaveLength(2);
  expect(el.querySelectorAll('.agent-markdown > ul > li')).toHaveLength(2);
  await act(async () => root.unmount());
});

it('renders only recognized whole-response clarification JSON, without hiding other or malformed content', () => {
  expect(parseClarification('{"question":"Quelle information souhaitez-vous ?"}')).toEqual({ text: 'Quelle information souhaitez-vous ?', question: null });
  expect(isStreamingClarification('{"question":"Quelle')).toBe(true);
  expect(isStreamingClarification('Voici une réponse')).toBe(false);
  const json = '{"question":"Quelle page ?","options":["Factures","Devis"]}';
  expect(clarificationText(json)).toBe('Quelle page ?\n- Factures\n- Devis');
  expect(parseClarification(json)).toEqual({ text: '', question: { question: 'Quelle page ?', options: ['Factures', 'Devis'] } });
  expect(parseClarification('```json\n' + json + '\n```').question?.options).toEqual(['Factures', 'Devis']);
  for (const text of ['{"question":"Quelle page ?","secret":42}', '{"question":', 'Voici du JSON : ' + json, '{"question":"Q","options":["A"]}']) {
    expect(parseClarification(text)).toEqual({ text, question: null });
  }
});

it('handles a clarification followed by the server web-source footer', () => {
  const raw = '{"question":"Quel taux ?","options":["USD","EUR"]}';
  const footer = 'Sources web : aucun lien fourni par la recherche.';
  expect(parseClarification(raw + '\n\n' + footer)).toEqual({ text: footer, question: { question: 'Quel taux ?', options: ['USD', 'EUR'] } });
  const linked = 'Sources web (liens fournis par la recherche) :\n- [Source 1](https://example.com/)';
  expect(parseClarification('```atlas-clarification\n' + raw + '\n```\n\n' + linked)).toEqual({ text: linked, question: { question: 'Quel taux ?', options: ['USD', 'EUR'] } });
});
