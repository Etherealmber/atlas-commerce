import { randomUUID, webcrypto } from 'node:crypto';
import { createClient } from 'rivetkit/client';
import { describe, expect, it } from 'vitest';

type JournalItem = { path: string; ciphertext: string; destination: 'r2' | 'supabase' };
type JournalActor = {
  enqueueBatch: (input: { items: JournalItem[] }) => Promise<{ accepted: boolean; accepted_count?: number; code?: string }>;
  nextBatch: (input?: { limit?: number }) => Promise<{ items: JournalItem[] }>;
  acknowledge: (input: { paths: string[] }) => Promise<{ acknowledged: boolean; removed_count?: number; pending_count?: number }>;
  status: () => Promise<{ pending_count: number; last_failure: { reason: string } | null }>;
  recordFailure: (input: { reason: string }) => Promise<{ recorded: boolean }>;
};

const localEndpoint = process.env.RIVET_LOCAL_ENDPOINT;
const localIntegrationTest = localEndpoint ? it : it.skip;
const secret = new Uint8Array(32).fill(23);

async function makeItem(destination: 'r2' | 'supabase' = 'supabase', path?: string, message = 'local migration test') {
  const now = new Date().toISOString();
  const eventPath = path ?? `api-journal/v1/${now.slice(0, 10)}/${now.replace(/[:.]/g, '-')}-${randomUUID()}.journal`;
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const key = await webcrypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt']);
  const encrypted = new Uint8Array(await webcrypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(eventPath) },
    key,
    new TextEncoder().encode(JSON.stringify({ version: 1, created_at: now, message })),
  ));
  const framed = new Uint8Array(16 + encrypted.length);
  framed.set(new TextEncoder().encode('AJR1'));
  framed.set(iv, 4);
  framed.set(encrypted, 16);
  return { path: eventPath, ciphertext: Buffer.from(framed).toString('base64'), destination } as const;
}

const localRivetClient = localEndpoint
  ? createClient({ endpoint: localEndpoint }) as unknown as { journalBuffer: { getOrCreate: (key: string[]) => JournalActor } }
  : null;

describe('Rivet JournalBuffer migration spike', () => {
  localIntegrationTest('persists encrypted items with idempotency, cursor reads, and explicit acknowledgements', async () => {
    const actor = localRivetClient!.journalBuffer.getOrCreate([`migration-test-${randomUUID()}`]);
    const first = await makeItem();
    const second = await makeItem('r2');
    const orderedPaths = [first.path, second.path].sort();

    expect(await actor.enqueueBatch({ items: [first, second] })).toEqual({ accepted: true, accepted_count: 2 });
    expect(await actor.enqueueBatch({ items: [first, second] })).toEqual({ accepted: true, accepted_count: 2 });
    expect((await actor.status()).pending_count).toBe(2);

    const conflict = await makeItem('supabase', first.path, 'same event key, different payload');
    const notPartiallyAccepted = await makeItem();
    expect(await actor.enqueueBatch({ items: [conflict, notPartiallyAccepted] })).toEqual({ accepted: false, code: 'conflict' });
    expect((await actor.status()).pending_count).toBe(2);

    const one = await actor.nextBatch({ limit: 1 });
    const two = await actor.nextBatch({ limit: 1 });
    expect(one.items.map((item) => item.path)).toEqual([orderedPaths[0]]);
    expect(two.items.map((item) => item.path)).toEqual([orderedPaths[1]]);
    expect((await actor.status()).pending_count).toBe(2);

    expect(await actor.acknowledge({ paths: [orderedPaths[0]] })).toMatchObject({ acknowledged: true, removed_count: 1, pending_count: 1 });
    expect(await actor.recordFailure({ reason: 'service' })).toEqual({ recorded: true });
    expect((await actor.status()).last_failure).toMatchObject({ reason: 'service' });
    expect(await actor.acknowledge({ paths: [orderedPaths[1]] })).toMatchObject({ acknowledged: true, removed_count: 1, pending_count: 0 });
    expect(await actor.status()).toMatchObject({ pending_count: 0, last_failure: null });
  });
});
