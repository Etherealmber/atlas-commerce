import { afterAll, expect, it } from 'vitest';
import { setup } from 'rivetkit';
import { setupTest } from 'rivetkit/test';
import { restoreCoordinator } from '../../services/rivet-actors/restore-coordinator.js';

const registry = setup({ use: { restoreCoordinator } });

// Stop the managed local engine while this worker is still alive so the next
// test file does not find a lingering engine process or storage lock.
afterAll(async () => { await registry.shutdown(); });
const KEY = ['backup-retry-test'];

it('reclaims a stale backup under a fresh Rivet lease without changing its identity or first start time', async (ctx) => {
  const { client } = await setupTest(ctx, registry);
  const actor = client.restoreCoordinator.getOrCreate(KEY);
  const queued = await actor.enqueueBackup({ force: true, skip_backup: false });
  expect(queued).toMatchObject({ ok: true, already_running: false, data: { status: 'queued', attempts: 0 } });
  const id = queued.data!.id;
  const firstClaimAt = Date.now();
  const first = await actor.claimNext({ now: firstClaimAt });
  expect(first).toMatchObject({ claimed: true, kind: 'backup', job: { id, status: 'running', attempts: 1 } });
  const firstStartedAt = first.job!.started_at;
  const firstToken = first.lease_token!;
  expect(await actor.claimNext({ now: firstClaimAt + 60_000 })).toMatchObject({ claimed: false, reason: 'busy' });

  // A restarted consumer may recover an abandoned attempt after its bounded
  // lease/staleness period. The stale token cannot publish over the new run.
  const retryAt = firstClaimAt + 20 * 60_000 + 1;
  const retry = await actor.claimNext({ now: retryAt });
  expect(retry).toMatchObject({ claimed: true, kind: 'backup', job: { id, status: 'running', attempts: 2, started_at: firstStartedAt } });
  expect(retry.lease_token).not.toBe(firstToken);
  expect(await actor.finishBackup({ id, lease_token: firstToken, status: 'ok', result: { success: true } }))
    .toMatchObject({ ok: false, code: 'BACKUP_LEASE_LOST' });
  expect(await actor.finishBackup({ id, lease_token: retry.lease_token!, status: 'ok', result: { success: true, snapshot_written: true } }))
    .toMatchObject({ ok: true, data: { id, status: 'ok', attempts: 2, result: { snapshot_written: true } } });
  expect((await actor.status()).backup).toMatchObject({ id, status: 'ok', attempts: 2, started_at: firstStartedAt });
});
