/** Synthetic Supabase RPC fixture: preserves encrypted payloads and version checks. */
export function agentHistoryFixture() {
  const parents = new Map<string, { payload: string; version: string }>();
  const transcripts = new Map<string, { payload: string; version: string }>();
  return (name: string, body: any): Response | undefined => {
    const isTranscript = name.startsWith('atlas_agent_transcript_');
    if (!['atlas_agent_get', 'atlas_agent_put', 'atlas_agent_transcript_get', 'atlas_agent_transcript_put'].includes(name)) return undefined;
    const store = isTranscript ? transcripts : parents;
    const key = `${body.p_account}:${body.p_thread}`;
    const current = store.get(key);
    if (name.endsWith('_get')) return Response.json(current || null);
    if ((current?.version ?? null) !== body.p_expected_version) return Response.json({ ok: false, conflict: true });
    const version = String(Number(current?.version || 0) + 1);
    store.set(key, { payload: body.p_payload, version });
    return Response.json({ ok: true, version });
  };
}
