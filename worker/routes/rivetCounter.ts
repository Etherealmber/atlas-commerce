import { createClient } from 'rivetkit/client';
import type { Hono } from 'hono';
import type { Env } from '../env';

const DEFAULT_RIVET_ENDPOINT = 'https://haytamhgghts02-api.onrivet.dev';
const COUNTER_KEY = ['atlas-demo'] as const;
const MAX_INCREMENT = 1000;

type CounterActorHandle = {
  getCount: () => Promise<number>;
  increment: (amount: number) => Promise<number>;
};

type JournalProbeItem = { path: string; ciphertext: string; destination: 'r2' };
type JournalBufferProbeActor = {
  enqueueBatch: (payload: { items: JournalProbeItem[] }) => Promise<{ accepted: boolean; accepted_count?: number }>;
  nextBatch: (options: { limit: number }) => Promise<{ items: JournalProbeItem[] }>;
  acknowledge: (payload: { paths: string[] }) => Promise<{ acknowledged: boolean; removed_count?: number; pending_count?: number }>;
  status: () => Promise<{ pending_count: number }>;
};

type CounterClient = {
  counter: {
    getOrCreate: (key: readonly string[]) => CounterActorHandle;
  };
  journalBuffer?: {
    getOrCreate: (key: readonly string[]) => JournalBufferProbeActor;
  };
};

type RivetClientConfig = { endpoint: string; token: string };
type RivetClientFactory = (config: RivetClientConfig) => CounterClient;
type OwnerCheck = (c: any) => { ok: true; username: string } | { ok: false; response: Response };

interface RivetCounterRouteDeps {
  requireOwner: OwnerCheck;
  /** Injection seam for tests; production uses the RivetKit client SDK. */
  createRivetClient?: RivetClientFactory;
}

function rivetConfig(env: Env): RivetClientConfig | null {
  const token = String(env.RIVET_TOKEN || '').trim();
  const endpoint = String(env.RIVET_ENDPOINT || DEFAULT_RIVET_ENDPOINT).trim();
  if (!token) return null;

  try {
    const url = new URL(endpoint);
    // This demo is pinned to the cluster supplied by the owner. Reject URLs
    // with credentials, paths, queries, or other hosts to avoid SSRF/misroutes.
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'haytamhgghts02-api.onrivet.dev' ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    ) return null;
    return { endpoint: url.origin, token };
  } catch {
    return null;
  }
}

const JOURNAL_PROBE_KEY = ['settings-probe'] as const;

async function syntheticJournalCiphertext(path: string, createdAt: string): Promise<string> {
  const rawKey = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const payload = new TextEncoder().encode(JSON.stringify({ version: 1, created_at: createdAt, probe: 'settings-only' }));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(path) },
    key,
    payload,
  ));
  const framed = new Uint8Array(16 + encrypted.length);
  framed.set(new TextEncoder().encode('AJR1'));
  framed.set(iv, 4);
  framed.set(encrypted, 16);
  let binary = '';
  for (const byte of framed) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function registerRivetCounterRoutes(app: Hono<any>, deps: RivetCounterRouteDeps): void {
  const createRivetClient: RivetClientFactory = deps.createRivetClient || ((config) =>
    createClient(config) as unknown as CounterClient);

  app.get('/api/admin/rivet/counter', async (c) => {
    const auth = deps.requireOwner(c);
    if (!auth.ok) return auth.response;
    const config = rivetConfig(c.env);
    if (!config) {
      return c.json({ success: false, code: 'RIVET_NOT_CONFIGURED', error: 'Le compteur Rivet n’est pas configuré.' }, 503);
    }

    try {
      const actor = createRivetClient(config).counter.getOrCreate(COUNTER_KEY);
      const count = await actor.getCount();
      return c.json({ success: true, data: { key: COUNTER_KEY[0], count } });
    } catch {
      // Rivet errors can contain endpoint/authorization details. Return and log
      // only a stable code; never include request credentials or upstream text.
      console.error('rivet_counter_read_failed');
      return c.json({ success: false, code: 'RIVET_ACTOR_UNAVAILABLE', error: 'Le compteur Rivet est temporairement indisponible.' }, 502);
    }
  });

  app.post('/api/admin/rivet/journal-buffer/probe', async (c) => {
    const auth = deps.requireOwner(c);
    if (!auth.ok) return auth.response;
    const config = rivetConfig(c.env);
    if (!config) {
      return c.json({ success: false, code: 'RIVET_NOT_CONFIGURED', error: 'Le cluster Rivet n’est pas configuré.' }, 503);
    }

    const createdAt = new Date().toISOString();
    const path = `api-journal/v1/${createdAt.slice(0, 10)}/${createdAt.replace(/[:.]/g, '-')}-${crypto.randomUUID()}.journal`;
    let actor: JournalBufferProbeActor | undefined;
    let enqueueAttempted = false;
    let acknowledged = false;

    try {
      actor = createRivetClient(config).journalBuffer?.getOrCreate(JOURNAL_PROBE_KEY);
      if (!actor) {
        return c.json({ success: false, code: 'RIVET_JOURNAL_BUFFER_UNAVAILABLE', error: 'Le JournalBuffer de test n’est pas disponible sur ce build Rivet.' }, 503);
      }

      const before = await actor.status();
      if (!Number.isSafeInteger(before.pending_count) || before.pending_count !== 0) {
        return c.json({ success: false, code: 'RIVET_JOURNAL_PROBE_NOT_EMPTY', error: 'La file isolée du test contient déjà des éléments ; aucune donnée n’a été modifiée.' }, 409);
      }

      const item: JournalProbeItem = {
        path,
        ciphertext: await syntheticJournalCiphertext(path, createdAt),
        destination: 'r2',
      };
      enqueueAttempted = true;
      const enqueued = await actor.enqueueBatch({ items: [item] });
      if (!enqueued.accepted || enqueued.accepted_count !== 1) throw new Error('enqueue_rejected');

      const batch = await actor.nextBatch({ limit: 1 });
      const readItem = batch.items.find((candidate) => candidate.path === path);
      if (!readItem || readItem.ciphertext !== item.ciphertext || readItem.destination !== item.destination) {
        throw new Error('readback_mismatch');
      }

      const ack = await actor.acknowledge({ paths: [path] });
      if (!ack.acknowledged || ack.removed_count !== 1 || ack.pending_count !== 0) {
        throw new Error('acknowledgement_failed');
      }
      acknowledged = true;

      const after = await actor.status();
      if (after.pending_count !== 0) throw new Error('pending_items_remain');
      return c.json({
        success: true,
        data: {
          key: JOURNAL_PROBE_KEY[0],
          enqueued: 1,
          read: 1,
          acknowledged: 1,
          pending_count: after.pending_count,
          sink_delivery_tested: false,
        },
      });
    } catch {
      let cleanupOk = true;
      if (actor && enqueueAttempted && !acknowledged) {
        try {
          const cleanup = await actor.acknowledge({ paths: [path] });
          cleanupOk = cleanup.acknowledged;
        } catch {
          cleanupOk = false;
        }
      }
      if (!cleanupOk) console.error('rivet_journal_probe_cleanup_failed');
      console.error('rivet_journal_probe_failed');
      return c.json({
        success: false,
        code: cleanupOk ? 'RIVET_JOURNAL_PROBE_FAILED' : 'RIVET_JOURNAL_PROBE_CLEANUP_FAILED',
        error: cleanupOk
          ? 'Le test isolé du JournalBuffer a échoué ; le nettoyage a été tenté.'
          : 'Le test isolé du JournalBuffer a échoué et le nettoyage doit être vérifié.',
      }, 502);
    }
  });

  app.post('/api/admin/rivet/counter/increment', async (c) => {
    const auth = deps.requireOwner(c);
    if (!auth.ok) return auth.response;
    const config = rivetConfig(c.env);
    if (!config) {
      return c.json({ success: false, code: 'RIVET_NOT_CONFIGURED', error: 'Le compteur Rivet n’est pas configuré.' }, 503);
    }

    const body = await c.req.json().catch(() => ({})) as { amount?: unknown } | null;
    const amount = body && typeof body === 'object' && body.amount !== undefined ? body.amount : 1;
    if (!Number.isSafeInteger(amount) || Number(amount) < 1 || Number(amount) > MAX_INCREMENT) {
      return c.json({ success: false, code: 'RIVET_INCREMENT_INVALID', error: 'Le montant doit être un entier entre 1 et 1000.' }, 400);
    }

    try {
      const actor = createRivetClient(config).counter.getOrCreate(COUNTER_KEY);
      const count = await actor.increment(Number(amount));
      return c.json({ success: true, data: { key: COUNTER_KEY[0], count } });
    } catch {
      console.error('rivet_counter_increment_failed');
      return c.json({ success: false, code: 'RIVET_ACTOR_UNAVAILABLE', error: 'Le compteur Rivet est temporairement indisponible.' }, 502);
    }
  });
}
