/**
 * Isolated, read-only comparison of a planned migration with destination records.
 * Callers MUST fence and drain both source and destination writers, supply every
 * destination owner/kind domain (including empty ones), and keep plaintext in
 * memory only. This cannot discover omitted domains or establish a snapshot.
 * Not connected to production routes or a migration runner.
 */
import type { Env } from '../env';
import type { KnowledgeMigrationItemDraft } from './agentKnowledgeMigrationDraft';
import { pageKnowledgeDraft, type KnowledgeKind } from './agentKnowledgeSupabaseDraft';

type Domain = { scope: { namespace: string; owner: string }; kind: KnowledgeKind };
const kinds = new Set(['memory', 'context', 'guardrail', 'tool_pref', 'doc']);
const domainKey = (d: Domain) => JSON.stringify([d.scope.namespace, d.scope.owner, d.kind]);
const fail = (): never => { throw new Error('Knowledge migration verification failed'); };
const MAX_DOMAINS = 10000;
const MAX_ITEMS = 25000;
const MAX_BYTES = 25_000_000;

export async function verifyKnowledgeMigrationDraft(env: Env, domains: Domain[], expected: KnowledgeMigrationItemDraft[], fetcher: typeof fetch = fetch): Promise<{ domains: number; items: number }> {
  if (!Array.isArray(domains) || !Array.isArray(expected) || domains.length > MAX_DOMAINS || expected.length > MAX_ITEMS) fail();
  const byDomain = new Map<string, Map<string, string>>();
  for (const d of domains) {
    if (!d?.scope || typeof d.scope.namespace !== 'string' || typeof d.scope.owner !== 'string' || !/^[a-zA-Z0-9:_-]{1,128}$/.test(d.scope.namespace) || !/^[a-zA-Z0-9:_-]{1,128}$/.test(d.scope.owner) || !kinds.has(d.kind)) fail();
    const key = domainKey(d); if (byDomain.has(key)) fail(); byDomain.set(key, new Map());
  }
  let bytes = 0;
  for (const item of expected) {
    if (!item?.scope || typeof item.value !== 'string' || typeof item.id !== 'string' || !/^[a-f0-9]{32}$/.test(item.id)) fail();
    const records = byDomain.get(domainKey(item)); if (!records || records.has(item.id)) fail();
    bytes += new TextEncoder().encode(item.value).length; if (bytes > MAX_BYTES) fail();
    records!.set(item.id, item.value);
  }
  let items = 0;
  for (const domain of domains) {
    const remaining = byDomain.get(domainKey(domain))!;
    let after: string | null = null;
    for (;;) {
      const page = await pageKnowledgeDraft(env, domain.scope, domain.kind, after, fetcher);
      for (const row of page) {
        if (++items > MAX_ITEMS || !remaining.has(row.id) || remaining.get(row.id) !== row.value) fail();
        remaining.delete(row.id);
      }
      if (page.length < 50) break;
      after = page[page.length - 1].id;
    }
    if (remaining.size) fail();
  }
  return { domains: domains.length, items };
}
