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

type CounterClient = {
  counter: {
    getOrCreate: (key: readonly string[]) => CounterActorHandle;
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
