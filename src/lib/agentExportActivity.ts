/** Only bounded, non-sensitive status metadata is exported. */
export type ExportTool = { name: string; ok?: boolean };
export type ProgressEntry = { kind: 'preparing' | 'tool_start' | 'tool_ok' | 'tool_error' | 'answer_start' | 'completed'; ms: number; name?: string };
export type SavedProgress = { requested_effort: 'none' | 'low' | 'medium' | 'high'; events: ProgressEntry[] };
const kinds = new Set(['preparing', 'tool_start', 'tool_ok', 'tool_error', 'answer_start', 'completed']);
export function exportToolActivity(value: unknown): ExportTool[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 40).flatMap((item: any) => {
    if (!item || typeof item.name !== 'string' || !/^[A-Za-z0-9_]{1,80}$/.test(item.name)) return [];
    return [{ name: item.name, ...(typeof item.ok === 'boolean' ? { ok: item.ok } : {}) }];
  });
}
export function exportProgress(value: unknown): SavedProgress | undefined {
  const p = value as any;
  if (!p || !['none', 'low', 'medium', 'high'].includes(p.requested_effort) || !Array.isArray(p.events)) return undefined;
  const events: ProgressEntry[] = p.events.slice(0, 50).flatMap((e: any) => {
    if (!e || !kinds.has(e.kind) || !Number.isSafeInteger(e.ms) || e.ms < 0 || e.ms > 86_400_000) return [];
    const name = typeof e.name === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(e.name) ? e.name : undefined;
    if (e.kind.startsWith('tool_') && !name) return [];
    return [{ kind: e.kind, ms: e.ms, ...(name ? { name } : {}) }];
  });
  return { requested_effort: p.requested_effort, events };
}

/** Provider-reported text is bounded and may contain sensitive or inaccurate information. */
export function exportReasoning(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.slice(0, 12000) : undefined;
}
