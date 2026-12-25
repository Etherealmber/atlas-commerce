/**
 * Durable Object fallback for the isolated demo sandbox.
 *
 * The legacy `DemoHub` Durable Object stays exported and migrated in
 * `wrangler.jsonc`. When the Rivet actor service is unreachable or still
 * cold-starting, demo login falls back to this binding so `test / test`
 * continues to work. The adapter exposes the same RPC shape as the Rivet
 * actor client (`DemoRivetClient`).
 */
import type { DemoHubActor, DemoRivetClient } from './rivet';

type DemoHubNamespace = DurableObjectNamespace;

export function createDurableDemoClient(namespace: DemoHubNamespace | undefined | null): DemoRivetClient | null {
  if (!namespace || typeof namespace.idFromName !== 'function' || typeof namespace.get !== 'function') return null;

  const actorFor = (rawKey: string): DemoHubActor => {
    const stub = namespace.get(namespace.idFromName(String(rawKey)));
    const call = async (
      path: string,
      init: { method?: string; body?: unknown; generation?: number } = {},
    ): Promise<any> => {
      const headers: Record<string, string> = {};
      if (init.body !== undefined) headers['Content-Type'] = 'application/json';
      if (init.generation !== undefined) headers['X-Demo-Generation'] = String(init.generation);
      const res = await stub.fetch(`https://demo-hub.internal${path}`, {
        method: init.method || 'POST',
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
      let data: any = null;
      try {
        data = await res.json();
      } catch {
        data = { ok: false, error: `HTTP ${res.status}` };
      }
      if (!data || typeof data !== 'object') data = { ok: false, error: `HTTP ${res.status}` };
      if (!('ok' in data)) data.ok = res.ok;
      const expires = res.headers.get('X-Demo-Expires-At');
      if (expires && data.expires_at == null) data.expires_at = Number(expires);
      return data;
    };

    return {
      status: () => call('/status', { method: 'GET' }),
      session: () => call('/session', { body: {} }),
      seeded: (input) => call('/seeded', { body: input }),
      touch: (input) => call('/touch', { body: input, generation: input.generation }),
      query: (input) => call('/query', { body: input.statement, generation: input.generation }),
      batch: (input) => call('/batch', { body: { statements: input.statements }, generation: input.generation }),
      exec: (input) => call('/exec', { body: { sql: input.sql }, generation: input.generation }),
      ipQuota: (input) => call('/ip-quota', { body: input }),
      health: async () => ({ ok: true }),
      getLegacyCleanupCursor: async () => ({ cursor: null }),
      setLegacyCleanupCursor: async () => ({ ok: false }),
    };
  };

  return {
    demoHub: {
      getOrCreate: actorFor,
      get: actorFor,
    },
  };
}
