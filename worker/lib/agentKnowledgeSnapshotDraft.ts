import type { KnowledgeSnapshotDraft } from './agentKnowledgeMigrationDraft';

/**
 * Bounded, read-only inventory for the isolated migration experiment. This does
 * NOT fence writers or give a transactional snapshot: the caller must stop and
 * drain all legacy writers first. Counts catch some changes, not all changes.
 * Results contain plaintext and must never be logged or saved unencrypted.
 */
const sources = [
  { output:'memory', table:'agent_memory', columns:'id, username, scope, content, created_at', key:'id', numeric:true },
  { output:'context', table:'agent_context', columns:'scope, text, updated_at', key:'scope', numeric:false },
  { output:'guardrails', table:'agent_guardrails', columns:'id, rule, active, created_at', key:'id', numeric:true },
  { output:'toolPrefs', table:'agent_tool_prefs', columns:'tool, enabled, updated_at', key:'tool', numeric:false },
  { output:'docs', table:'agent_docs', columns:'id, name, content, chars, created_at', key:'id', numeric:true },
] as const;
const PAGE = 100;
const MAX_ROWS = 5000;
const MAX_BYTES = 10_000_000;
const encoder = new TextEncoder();
function binaryCompare(a: string, b: string): number {
  const x=encoder.encode(a), y=encoder.encode(b);
  for (let i=0;i<Math.min(x.length,y.length);i++) if (x[i] !== y[i]) return x[i]-y[i];
  return x.length-y.length;
}
function invalid(): never { throw new Error('Knowledge snapshot unavailable or changed'); }

export async function readKnowledgeSnapshotDraft(db: D1Database): Promise<KnowledgeSnapshotDraft> {
  const output: Record<string, any[]> = {};
  let bytes = 0;
  for (const source of sources) {
    const count = async () => {
      const row = await db.prepare(`SELECT count(*) AS n FROM ${source.table}`).first<{n:number}>();
      if (!row || !Number.isSafeInteger(row.n) || row.n < 0 || row.n > MAX_ROWS) invalid();
      return row.n;
    };
    const expected = await count();
    const rows: any[] = []; let after: number | string = source.numeric ? 0 : '';
    for (;;) {
      // Identifiers are static constants above, never input from a request.
      const response = await db.prepare(`SELECT ${source.columns} FROM ${source.table} WHERE ${source.key} > ? ORDER BY ${source.key} COLLATE BINARY ASC LIMIT ?`).bind(after, PAGE).all();
      if (!response.success || !Array.isArray(response.results) || response.results.length > PAGE) invalid();
      for (const row of response.results as Record<string, unknown>[]) {
        const key = row?.[source.key];
        if (source.numeric ? typeof key !== 'number' || !Number.isSafeInteger(key) || key <= (after as number)
          : typeof key !== 'string' || binaryCompare(key, after as string) <= 0) invalid();
        after = key as string | number;
        bytes += encoder.encode(JSON.stringify(row)).length;
        if (bytes > MAX_BYTES || rows.length >= MAX_ROWS) invalid();
        rows.push(row);
      }
      if (response.results.length < PAGE) break;
    }
    if (rows.length !== expected || await count() !== expected) invalid();
    output[source.output] = rows;
  }
  return output as KnowledgeSnapshotDraft;
}

/**
 * Experimental preflight only: two identical inventories detect many edits
 * that counts alone miss. This is NOT a snapshot or writer fence: a write can
 * occur before, between, or after reads (including an ABA change). Never use
 * equality as authorization to cut over or to skip stopping/draining writers.
 * Both inventories contain plaintext and must not be logged or persisted.
 */
export async function readStableKnowledgeSnapshotDraft(db: D1Database): Promise<KnowledgeSnapshotDraft> {
  const first = await readKnowledgeSnapshotDraft(db);
  const second = await readKnowledgeSnapshotDraft(db);
  // Each inventory is ordered by its source key and uses a fixed column list.
  // Compare exact values, not hashes or counts, to avoid silently missing edits.
  if (JSON.stringify(first) !== JSON.stringify(second)) invalid();
  return second;
}
