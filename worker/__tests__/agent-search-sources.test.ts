import { describe, expect, it } from 'vitest';
import { agentSearchLinks, formatAgentSearchReply } from '../lib/agentSearchSources';

describe('Agent web search sources', () => {
  it('keeps only bounded web links provided in search annotations or text', () => {
    const links = agentSearchLinks({ content: 'Result [site](https://example.com/a) 【1†L4-L9】', annotations: [
      { type: 'url_citation', url_citation: { url: 'https://example.com/a' } },
      { type: 'url_citation', url_citation: { url: 'javascript:alert(1)' } },
      { type: 'url_citation', url_citation: { url: 'https://user:password@example.org/' } },
    ] });
    expect(links).toEqual(['https://example.com/a']);
    const reply = formatAgentSearchReply('A fact [1†L4-L9] 【2†L1-L5】', links);
    expect(reply).not.toContain('†');
    expect(reply).toContain('[Source 1](https://example.com/a)');
  });
  it('does not invent a source if none is provided', () => {
    expect(formatAgentSearchReply('A fact 【1†L1-L3】', [])).toContain('aucun lien fourni');
  });
});
