import { afterAll, expect, it } from 'vitest';
import { setup } from 'rivetkit';
import { setupTest } from 'rivetkit/test';
import { restoreCoordinator } from '../../services/rivet-actors/restore-coordinator.js';

const registry = setup({ use: { restoreCoordinator } });

// Stop the managed local engine while this worker is still alive so the next
// test file does not find a lingering engine process or storage lock.
afterAll(async () => { await registry.shutdown(); });
const KEY = ['restore-coordinator-test'];

it('stores restore reservations in Rivet and fences cancellation against commit start', async (ctx) => {
  const { client } = await setupTest(ctx, registry);
  const actor = client.restoreCoordinator.getOrCreate(KEY);

  const reserve = await actor.reserveRestore({ id: 'restore-a', status: 'running', message: 'reserved' });
  expect(reserve).toMatchObject({ ok: true, data: { id: 'restore-a', reservation_required: true, start: false } });
  expect(await actor.reserveRestore({ id: 'restore-b', status: 'running' })).toMatchObject({ ok: false, code: 'RESTORE_BUSY_OR_FINISHED' });
  expect(await actor.startRestore({ id: 'restore-a', patch: { status: 'running', work_key: 'backups/restore-work/restore-a.abk' } }))
    .toMatchObject({ ok: true, data: { id: 'restore-a', start: true } });

  const claim = await actor.claimNext();
  expect(claim).toMatchObject({ claimed: true, kind: 'restore', job: { id: 'restore-a', start: true } });
  const token = claim.lease_token!;
  expect(await actor.cancelRestore({ id: 'restore-a' })).toMatchObject({ ok: true, data: { status: 'failed', cancel: true } });
  expect(await actor.renewLease({ kind: 'restore', id: 'restore-a', lease_token: token })).toMatchObject({ ok: false });
});

it('persists the commit fence and scheduled-backup queue under the Actor lease', async (ctx) => {
  const { client } = await setupTest(ctx, registry);
  const actor = client.restoreCoordinator.getOrCreate(KEY);
  const reserve = await actor.reserveRestore({ id: 'restore-commit', status: 'running' });
  expect(reserve.ok).toBe(true);
  await actor.startRestore({ id: 'restore-commit', patch: { status: 'running', work_key: 'backups/restore-work/restore-commit.abk' } });
  const restore = await actor.claimNext();
  expect(restore.kind).toBe('restore');
  const token = restore.lease_token!;
  expect(await actor.updateRestoreFromWorker({
    id: 'restore-commit', lease_token: token,
    patch: { status: 'running', commit_started: true, commit_payload_hash: 'a'.repeat(64), commit_rows: 1 },
  })).toMatchObject({ ok: true, data: { commit_started: true, commit_rows: 1 } });
  expect(await actor.cancelRestore({ id: 'restore-commit' })).toMatchObject({ ok: false, code: 'RESTORE_NOT_CANCELLABLE' });
  expect(await actor.finishRestore({ id: 'restore-commit', lease_token: token, patch: { status: 'ok', message: 'done' } }))
    .toMatchObject({ ok: true, data: { status: 'ok' } });

  const enqueued = await actor.enqueueBackup({ force: true, skip_backup: false });
  expect(enqueued).toMatchObject({ ok: true, already_running: false, data: { status: 'queued', force: true } });
  expect(await actor.enqueueBackup({})).toMatchObject({ ok: true, already_running: true, data: { id: enqueued.data?.id } });
  const backup = await actor.claimNext();
  expect(backup).toMatchObject({ claimed: true, kind: 'backup', job: { id: enqueued.data?.id, status: 'running', attempts: 1 } });
  expect(await actor.finishBackup({ id: backup.job!.id, lease_token: backup.lease_token!, status: 'ok', result: { success: true } }))
    .toMatchObject({ ok: true, data: { status: 'ok', result: { success: true } } });
  expect((await actor.status()).backup).toMatchObject({ id: enqueued.data?.id, status: 'ok' });
});
