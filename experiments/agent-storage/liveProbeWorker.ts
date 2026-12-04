/** Temporary, standalone Worker for synthetic Agent PostgREST checks only. */
import type { Env } from '../../worker/env';
import { probeAgentStorage } from '../../worker/lib/agentStorageProbe';
import { AgentStorageConflict, AgentStorageUnavailable, getAgentDraft, putAgentDraft, tombstoneAgentDraft, getAgentTranscriptDraft, putAgentTranscriptDraft } from '../../worker/lib/agentSupabaseDraft';

type ProbeEnv = Env & { AGENT_PROBE_TOKEN?: string };
function authorised(request: Request, env: ProbeEnv): boolean {
  const expected = String(env.AGENT_PROBE_TOKEN || '');
  const supplied = request.headers.get('Authorization') || '';
  if (!/^[a-f0-9]{64}$/.test(expected) || supplied.length !== 71 || !supplied.startsWith('Bearer ')) return false;
  let difference = 0;
  for (let i = 0; i < 64; i++) difference |= expected.charCodeAt(i) ^ supplied.charCodeAt(i + 7);
  return difference === 0;
}
export default {
  async fetch(request: Request, env: ProbeEnv): Promise<Response> {
    const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/probe' || !authorised(request, env)) return new Response(null, { status: 404, headers });
    const user = `synthetic-probe-${crypto.randomUUID()}`;
    const thread = `test-${crypto.randomUUID()}`;
    const report: Record<string, string> = {};
    let created = false;
    try {
      const read = await probeAgentStorage(env);
      report.key_self_test = read.key_self_test;
      report.read_rpc = read.read_rpc;
      if (read.read_error) report.read_error = read.read_error;
      if (read.list_error) report.list_error = read.list_error;
      report.list_rpc = read.list_rpc || 'not_checked';
      if (read.key_self_test !== 'pass' || read.read_rpc !== 'pass' || read.list_rpc !== 'pass') throw new Error('read_probe');
      const summary = { title: 'synthetic', message_count: 1 };
      const first = await putAgentDraft(env, user, thread, 'synthetic-first', null, summary);
      created = true;
      report.create = 'pass';
      const record = await getAgentDraft(env, user, thread);
      if (!record || record.payload !== 'synthetic-first' || record.version !== first) throw new Error('read_back');
      report.read_back = 'pass';
      const second = await putAgentDraft(env, user, thread, 'synthetic-second', first, summary);
      if (!second || second === first) throw new Error('revision');
      let conflicted = false;
      try { await putAgentDraft(env, user, thread, 'synthetic-stale', first, summary); }
      catch (error) { if (error instanceof AgentStorageConflict) conflicted = true; else throw error; }
      if (!conflicted) throw new Error('cas');
      const latest = await getAgentDraft(env, user, thread);
      if (!latest || latest.version !== second || latest.payload !== 'synthetic-second') throw new Error('cas_read_back');
      report.update_and_stale_cas = 'pass';
      // Simultaneously race two independently encrypted writes against one
      // revision. Exactly one must commit; never retry an ambiguous result.
      const candidates = ['synthetic-race-a', 'synthetic-race-b'];
      const outcomes = await Promise.allSettled(candidates.map(value => putAgentDraft(env, user, thread, value, second, summary)));
      const winners = outcomes.map((outcome, i) => ({ outcome, value: candidates[i] })).filter(x => x.outcome.status === 'fulfilled');
      const losers = outcomes.filter(outcome => outcome.status === 'rejected');
      if (winners.length !== 1 || losers.length !== 1 || !(losers[0] as PromiseRejectedResult).reason || !((losers[0] as PromiseRejectedResult).reason instanceof AgentStorageConflict)) throw new Error('concurrent_cas');
      const winner = winners[0];
      const raced = await getAgentDraft(env, user, thread);
      if (!raced || raced.version !== (winner.outcome as PromiseFulfilledResult<string>).value || raced.payload !== winner.value) throw new Error('concurrent_read_back');
      report.concurrent_cas = 'pass';
      const transcriptVersion = await putAgentTranscriptDraft(env, user, thread, 'synthetic-context', null);
      const transcript = await getAgentTranscriptDraft(env, user, thread);
      if (!transcript || transcript.payload !== 'synthetic-context' || transcript.version !== transcriptVersion) throw new Error('transcript_read_back');
      let transcriptConflict = false;
      try { await putAgentTranscriptDraft(env, user, thread, 'synthetic-stale', null); }
      catch (error) { if (error instanceof AgentStorageConflict) transcriptConflict = true; else throw error; }
      if (!transcriptConflict) throw new Error('transcript_cas');
      report.transcript_and_cas = 'pass';
    } catch (error) {
      report.failure = error instanceof AgentStorageUnavailable ? error.reason : 'assertion_or_conflict';
    }
    if (created) {
      try {
        await tombstoneAgentDraft(env, user, thread);
        if (await getAgentDraft(env, user, thread) || await getAgentTranscriptDraft(env, user, thread)) throw new Error('tombstone_visible');
        let blocked = false;
        try { await putAgentTranscriptDraft(env, user, thread, 'synthetic-after-delete', null); }
        catch (error) { if (error instanceof AgentStorageConflict) blocked = true; else throw error; }
        if (!blocked) throw new Error('tombstone_revival');
        report.synthetic_tombstone = 'pass';
      }
      catch { report.synthetic_tombstone = 'failed'; }
    } else report.synthetic_tombstone = 'not_confirmed';
    const ok = report.update_and_stale_cas === 'pass' && report.concurrent_cas === 'pass' && report.transcript_and_cas === 'pass' && report.synthetic_tombstone === 'pass';
    return new Response(JSON.stringify({ ok, checks: report }), { status: ok ? 200 : 503, headers });
  },
};
