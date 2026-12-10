import { describe, expect, it } from 'vitest';
import { handleRestoreWriteFence } from '../lib/restoreWriteFence';

function harness() {
  const data = new Map<string, unknown>();
  let queue = Promise.resolve();
  const state = {
    storage: { get: async (k: string) => data.get(k), put: async (k: string, v: unknown) => { data.set(k, structuredClone(v)); } },
    blockConcurrencyWhile<T>(fn: () => Promise<T>) { const result = queue.then(fn); queue = result.then(() => {}, () => {}); return result; },
  } as unknown as DurableObjectState;
  const call = async (path: string, body?: unknown) => handleRestoreWriteFence(state, new Request('https://restore-hub/write-fence/' + path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }));
  return { state, data, call };
}

describe('durable restore write-fence primitive', () => {
  it('closes admission atomically and drains every admitted writer before release', async () => {
    const h = harness();
    const results = await Promise.all([h.call('enter', {}), h.call('enter', {}), h.call('begin', { owner: 'job-1' }), h.call('enter', {})]);
    const first: any = await results[0].json(); const second: any = await results[1].json();
    expect(await results[2].json()).toMatchObject({ drained: false, active: 2 });
    expect(results[3].status).toBe(503);
    expect((await h.call('end', { owner: 'job-1' })).status).toBe(409);
    expect((await h.call('begin', { owner: 'other' })).status).toBe(409);
    expect((await h.call('leave', { permit: first.permit })).status).toBe(200);
    expect((await h.call('leave', { permit: first.permit })).status).toBe(409);
    expect((await h.call('leave', { permit: second.permit })).status).toBe(200);
    expect(await (await h.call('begin', { owner: 'job-1' })).json()).toMatchObject({ drained: true, active: 0 });
    expect((await h.call('end', { owner: 'other' })).status).toBe(409);
    expect((await h.call('end', { owner: 'job-1' })).status).toBe(200);
    expect((await h.call('enter', {})).status).toBe(200);
  });
  it('persists closed state across handlers and does not expire on its own', async () => {
    const h = harness();
    await h.call('begin', { owner: 'job-1' });
    const response = await handleRestoreWriteFence(h.state, new Request('https://restore-hub/write-fence/status'));
    expect(await response.json()).toMatchObject({ closed: true, active: 0 });
    expect((await h.call('enter', {})).status).toBe(503);
  });
  it('fails closed on corrupt or unavailable storage', async () => {
    const h = harness();
    h.data.set('restore_write_fence_v1', { owner: null, permits: ['broken'] });
    expect((await h.call('enter', {})).status).toBe(503);
    expect((await h.call('end', { owner: 'job-1' })).status).toBe(503);
    h.state.storage.get = async () => { throw new Error('storage down'); };
    expect((await h.call('status')).status).toBe(503);
  });
});

it('keeps a lost permit and a disconnected restore owner fenced until explicitly reconciled', async () => {
  const h = harness();
  const admitted = await h.call('enter', {});
  const { permit } = await admitted.json() as { permit: string };
  await h.call('begin', { owner: 'restore-1' });
  // Simulate a lost client response: no timeout or new object handler can
  // infer that the external writer has actually stopped.
  expect((await h.call('end', { owner: 'restore-1' })).status).toBe(409);
  expect((await h.call('begin', { owner: 'restore-2' })).status).toBe(409);
  expect((await h.call('enter', {})).status).toBe(503);
  expect((await h.call('leave', { permit: crypto.randomUUID() })).status).toBe(409);
  expect(await (await h.call('status')).json()).toMatchObject({ closed: true, active: 1 });
  expect((await h.call('leave', { permit })).status).toBe(200);
  expect((await h.call('end', { owner: 'restore-1' })).status).toBe(200);
});
