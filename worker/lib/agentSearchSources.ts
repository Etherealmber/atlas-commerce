/** Links reported by the search response, not proof that a claim is correct. */
export function agentSearchLinks(message: unknown): string[] {
  const value = message as { content?: unknown; annotations?: unknown } | null;
  const candidates: unknown[] = [];
  if (Array.isArray(value?.annotations)) {
    for (const annotation of value.annotations.slice(0, 40)) {
      const entry = annotation as { type?: unknown; url_citation?: { url?: unknown } } | null;
      if (entry?.type === 'url_citation') candidates.push(entry.url_citation?.url);
    }
  }
  // Some search responses include links in content instead of annotations.
  if (typeof value?.content === 'string') {
    for (const match of value.content.slice(0, 12000).matchAll(/https?:\/\/[^\s<>"'\])}]+/gi)) candidates.push(match[0]);
  }
  const links = new Set<string>();
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate.length > 2048) continue;
    try {
      const url = new URL(candidate.replace(/[.,;!?]+$/, ''));
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
      links.add(url.href);
      if (links.size >= 8) break;
    } catch { /* ignore malformed links */ }
  }
  return [...links];
}

/** Opaque browser line markers have no stable URL mapping outside the provider. */
export function formatAgentSearchReply(reply: string, links: string[]): string {
  const cleaned = reply.replace(/【\d+(?:†[^】]*)?】|\[\d+†[^\]]+\]/g, '').trim();
  if (!links.length) return `${cleaned}\n\nSources web : aucun lien fourni par la recherche.`;
  return `${cleaned}\n\nSources web (liens fournis par la recherche) :\n${links.map((url, index) => `- [Source ${index + 1}](${url.replace(/[()]/g, c => c === '(' ? '%28' : '%29')})`).join('\n')}`;
}
