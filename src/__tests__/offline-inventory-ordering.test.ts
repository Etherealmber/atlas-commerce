// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import * as auth from '../auth';
import { discardOfflineInventoryOp, enqueueOfflineInventoryOp, listOfflineInventoryOps } from '../lib/offlineCatalog';
import { executeOrQueueOfflineInventoryOp, replayOfflineInventoryQueue } from '../lib/offlineInventoryClient';

// Models the browser's origin-wide exclusive lock manager, shared by clients.
let tail: Promise<unknown>;
beforeEach(() => {
  tail = Promise.resolve();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: (_name: string, _options: unknown, callback: () => Promise<unknown>) => {
      const next = tail.then(callback, callback);
      tail = next.catch(() => {});
      return next;
    },
  } });
  vi.spyOn(auth, 'getUsername').mockReturnValue('alice');
});
afterEach(() => { vi.restoreAllMocks(); });

it('serializes replay and an online submission, including cache work before the next write', async () => {
  await enqueueOfflineInventoryOp({ operation_id: 'old-ordering-test', kind: 'receive', product_id: 9001, location_id: 1, quantity_delta: 2, client_occurred_at: '2026-12-11T00:00:00Z', actor_username: 'alice', source_api_base: location.origin });
  let release!: () => void;
  const oldResult = new Promise<void>(resolve => { release = resolve; });
  const sent: string[] = [];
  vi.spyOn(api, 'postOfflineInventoryOp').mockImplementation(async (body: any) => {
    sent.push(body.operation_id);
    if (body.operation_id === 'old-ordering-test') await oldResult;
    return { data: { new_quantity: 2, revision: 1, product_total: 2 } } as any;
  });
  const replay = replayOfflineInventoryQueue();
  await vi.waitFor(() => expect(sent).toEqual(['old-ordering-test']));
  const submit = executeOrQueueOfflineInventoryOp({ kind: 'receive', product_id: 9001, location_id: 1, quantity_delta: 1, observed_quantity: 2, observed_revision: 1 });
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(sent).toEqual(['old-ordering-test']);
  release();
  expect((await replay).applied).toBe(1);
  expect((await submit).state).toBe('applied');
  expect(sent).toHaveLength(2);
  expect(await listOfflineInventoryOps()).toHaveLength(0);
});

it('queues a new online operation behind an identity-blocked head without sending either', async () => {
  await enqueueOfflineInventoryOp({ operation_id: 'blocked-ordering-test', kind: 'receive', product_id: 9001, location_id: 1, quantity_delta: 2, client_occurred_at: '2026-12-11T00:00:00Z', actor_username: 'other-user', source_api_base: location.origin });
  const send = vi.spyOn(api, 'postOfflineInventoryOp');
  const result = await executeOrQueueOfflineInventoryOp({ kind: 'receive', product_id: 9001, location_id: 1, quantity_delta: 1, observed_quantity: 2, observed_revision: 1 });
  expect(result.state).toBe('queued');
  expect(send).not.toHaveBeenCalled();
  const rows = await listOfflineInventoryOps();
  expect(rows.map(row => row.status)).toEqual(['blocked', 'pending']);
  for (const row of rows) await discardOfflineInventoryOp(row.seq!);
});

it('refuses to send when cross-tab locking is unavailable', async () => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
  const send = vi.spyOn(api, 'postOfflineInventoryOp');
  await expect(executeOrQueueOfflineInventoryOp({ kind: 'receive', product_id: 9001, location_id: 1, quantity_delta: 1, observed_quantity: 2, observed_revision: 1 })).rejects.toThrow('verrou inter-onglets');
  expect(send).not.toHaveBeenCalled();
});
