export type UsageRow = { day: string; model: string; calls: number; inputTokens: number; outputTokens: number; cachedTokens: number | null; cachedUnknownCalls: number };
export type AdminUsageRow = UsageRow & { account: string };
export type UsageTotal = { key: string; calls: number; inputTokens: number; outputTokens: number; cachedTokens: number | null; cachedUnknownCalls: number };
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** Reject incomplete or malformed data rather than draw misleading charts. */
export function validateUsagePreview(value: unknown, admin: boolean): UsageRow[] | AdminUsageRow[] {
  if (!Array.isArray(value) || value.length > 120) throw new Error('invalid report');
  const groups = new Set<string>();
  for (const row of value) {
    if (!row || typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) || typeof row.model !== 'string' || !row.model || row.model.length > 120 ||
      !count(row.calls) || row.calls < 1 || !count(row.inputTokens) || !count(row.outputTokens) || !count(row.cachedUnknownCalls) || row.cachedUnknownCalls > row.calls ||
      !(row.cachedTokens === null || (count(row.cachedTokens) && row.cachedTokens <= row.inputTokens)) ||
      (row.cachedTokens === null && row.cachedUnknownCalls !== row.calls) || (row.cachedTokens !== null && row.cachedUnknownCalls === row.calls) ||
      (admin && (typeof row.account !== 'string' || !/^(owner|user:[1-9][0-9]*)$/.test(row.account)))) throw new Error('invalid report');
    const key=JSON.stringify([admin ? row.account : null,row.day,row.model]);
    if (groups.has(key)) throw new Error('duplicate group');
    groups.add(key);
  }
  return value;
}

export function sumUsagePreview(rows: UsageRow[], keyFor: (row: UsageRow) => string): UsageTotal[] {
  const totals = new Map<string, UsageTotal>();
  for (const row of rows) {
    const key = keyFor(row); let entry = totals.get(key);
    if (!entry) { entry = {key,calls:0,inputTokens:0,outputTokens:0,cachedTokens:null,cachedUnknownCalls:0}; totals.set(key,entry); }
    entry.calls += row.calls; entry.inputTokens += row.inputTokens; entry.outputTokens += row.outputTokens; entry.cachedUnknownCalls += row.cachedUnknownCalls;
    if (row.cachedTokens !== null) entry.cachedTokens = (entry.cachedTokens ?? 0) + row.cachedTokens;
    if (![entry.calls,entry.inputTokens,entry.outputTokens,entry.cachedUnknownCalls,entry.cachedTokens ?? 0,entry.inputTokens + entry.outputTokens].every(Number.isSafeInteger)) throw new Error('invalid report');
  }
  return [...totals.values()].sort((a,b) => a.key.localeCompare(b.key));
}
