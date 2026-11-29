/** Manual, live, synthetic probe only; never enabled by regular CI. */
import { expect, it } from 'vitest';
import worker from '../../experiments/agent-storage/liveProbeWorker';

it.skipIf(process.env.ATLAS_AGENT_LIVE_PROBE !== '1')('checks real Supabase synthetic encrypted history operations', async () => {
  const url = process.env.AGENT_TEST_SUPABASE_URL || '';
  const key = process.env.AGENT_TEST_SUPABASE_SECRET_KEY || '';
  expect(url && key ? 'configured' : 'missing').toBe('configured');
  const token = 'f'.repeat(64);
  const randomKey = crypto.getRandomValues(new Uint8Array(32));
  const env: any = {
    AGENT_PROBE_TOKEN: token, SUPABASE_JOURNAL_URL: url,
    SUPABASE_JOURNAL_SECRET_KEY: key,
    AGENT_HISTORY_ENCRYPTION_KEY: btoa(String.fromCharCode(...randomKey)),
  };
  const response = await worker.fetch(new Request('https://probe.invalid/probe', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }), env);
  const result: any = await response.json();
  // Fixed labels/status values only; never print requests, bodies or credentials.
  const allowed = ['key_self_test', 'read_rpc', 'list_rpc', 'create', 'read_back', 'update_and_stale_cas', 'concurrent_cas', 'transcript_and_cas', 'synthetic_tombstone', 'failure', 'read_error', 'list_error'];
  for (const name of allowed) {
    const value = result?.checks?.[name];
    if (typeof value === 'string' && /^[a-z_]{1,40}$/.test(value)) console.log(`probe ${name}: ${value}`);
  }
  const safeChecks = Object.fromEntries(allowed.map(name => [name, typeof result?.checks?.[name] === 'string' && /^[a-z_]{1,40}$/.test(result.checks[name]) ? result.checks[name] : 'not_reported']));
  expect(safeChecks.read_error).toBe('not_reported');
  expect(safeChecks).toMatchObject({ key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'pass', create: 'pass', read_back: 'pass', update_and_stale_cas: 'pass', concurrent_cas: 'pass', transcript_and_cas: 'pass', synthetic_tombstone: 'pass' });
  expect(response.status).toBe(200);
  expect(result.ok).toBe(true);
}, 60000);
