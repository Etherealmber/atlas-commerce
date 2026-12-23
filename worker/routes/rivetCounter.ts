import { createClient } from 'rivetkit/client';
import type { Hono } from 'hono';
import { PRODUCTION_JOURNAL_ACTOR_KEY, isRivetJournalSelected } from '../lib/journalRivet';
import { getCacheMetrics } from '../lib/cache';
import {
  UpstashRedisRestCache,
  resolveUpstashRedisCredentials,
  type UpstashDiagnostic,
  type UpstashDiagnosticReason,
  type UpstashFailureCategory,
} from '../lib/upstashRedisCache';
import { rivetConfig, type RivetClientConfig } from '../lib/rivetConfig';
import { RESTORE_COORDINATOR_KEY } from '../lib/restoreCoordinator';
import { AUTH_QR_ACTOR_KEY } from '../lib/authQrRivet';
import { RIVET_READ_CACHE_ACTOR_KEY, isRivetReadCacheEnabled } from '../lib/rivetReadCache';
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
  status: () => Promise<{ pending_count: number; oldest_pending?: string | null; last_failure?: { reason?: string; at?: string | null } | null }>;
};
type DemoHubProbeActor = { health: () => Promise<{ ok: boolean }> };
type RestoreCoordinatorProbeActor = { health: () => Promise<{ ok: boolean; schema?: number }> };
type AuthQrProbeActor = { health: () => Promise<{ ok: boolean; schema?: number }> };
type ReadCacheProbeActor = { health: () => Promise<{ ok: boolean; schema?: number }> };

type CounterClient = {
  counter: {
    getOrCreate: (key: readonly string[]) => CounterActorHandle;
  };
  journalBuffer?: {
    getOrCreate: (key: readonly string[]) => JournalBufferProbeActor;
  };
  demoHub?: {
    getOrCreate: (key: readonly string[]) => DemoHubProbeActor;
  };
  restoreCoordinator?: {
    getOrCreate: (key: readonly string[]) => RestoreCoordinatorProbeActor;
  };
  authQr?: {
    getOrCreate: (key: readonly string[]) => AuthQrProbeActor;
  };
  readCache?: {
    getOrCreate: (key: readonly string[]) => ReadCacheProbeActor;
  };
};

type RivetClientFactory = (config: RivetClientConfig) => CounterClient;
type OwnerCheck = (c: any) => { ok: true; username: string } | { ok: false; response: Response };

interface RivetCounterRouteDeps {
  requireOwner: OwnerCheck;
  /** Injection seam for tests; production uses the RivetKit client SDK. */
  createRivetClient?: RivetClientFactory;
}

const JOURNAL_PROBE_KEY = ['settings-probe'] as const;

async function boundedHealthCheck<T>(promise: Promise<T>, timeoutMs = 4_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('health_check_timeout')), timeoutMs); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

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

  app.get('/api/admin/providers-health', async (c) => {
    const auth = deps.requireOwner(c);
    if (!auth.ok) return auth.response;
    c.header('Cache-Control', 'no-store');

    const checkedAt = new Date().toISOString();
    const config = rivetConfig(c.env);
    let rivetStatus: 'not_configured' | 'connected' | 'partial' | 'unreachable' = 'not_configured';
    let counter: Record<string, unknown> = { status: 'not_configured', latency_ms: null };
    let journalBuffer: Record<string, unknown> = { status: 'not_configured', latency_ms: null };
    let demoHub: Record<string, unknown> = { status: 'not_configured', latency_ms: null };
    let restoreCoordinator: Record<string, unknown> = { status: 'not_configured', latency_ms: null };
    let authQr: Record<string, unknown> = { status: 'not_configured', latency_ms: null };
    let readCache: Record<string, unknown> = { status: 'not_configured', latency_ms: null };
    if (config) {
      const client = createRivetClient(config);
      const probe = async <T,>(read: () => Promise<T>) => {
        const startedAt = Date.now();
        try {
          const value = await boundedHealthCheck(Promise.resolve().then(read));
          return { ok: true, latency_ms: Date.now() - startedAt, value };
        } catch {
          return { ok: false, latency_ms: Date.now() - startedAt, value: null };
        }
      };
      const [counterResult, journalResult, demoHubResult, restoreResult, authQrResult, readCacheResult] = await Promise.all([
        probe(() => client.counter.getOrCreate(COUNTER_KEY).getCount()),
        probe(async () => {
          const actor = client.journalBuffer?.getOrCreate(PRODUCTION_JOURNAL_ACTOR_KEY);
          if (!actor) throw new Error('journal_actor_not_registered');
          const status = await actor.status();
          if (!Number.isSafeInteger(status.pending_count) || status.pending_count < 0) throw new Error('journal_status_invalid');
          const allowedFailures = new Set(['configuration', 'credentials', 'schema', 'event_or_schema', 'rate_limit', 'decrypt', 'service']);
          const reason = String(status.last_failure?.reason || '');
          return {
            pending_count: status.pending_count,
            oldest_pending: typeof status.oldest_pending === 'string' ? status.oldest_pending : null,
            last_failure: allowedFailures.has(reason)
              ? { reason, at: typeof status.last_failure?.at === 'string' ? status.last_failure.at : null }
              : null,
          };
        }),
        probe(async () => {
          const actor = client.demoHub?.getOrCreate(['provider-health']);
          if (!actor) throw new Error('demo_actor_not_registered');
          const status = await actor.health();
          if (status?.ok !== true) throw new Error('demo_health_invalid');
          return { read_rpc: 'pass' };
        }),
        probe(async () => {
          const actor = client.restoreCoordinator?.getOrCreate(RESTORE_COORDINATOR_KEY);
          if (!actor) throw new Error('restore_coordinator_not_registered');
          const status = await actor.health();
          if (status?.ok !== true) throw new Error('restore_coordinator_health_invalid');
          return { read_rpc: 'pass', schema: status.schema ?? null };
        }),
        probe(async () => {
          const actor = client.authQr?.getOrCreate(AUTH_QR_ACTOR_KEY);
          if (!actor) throw new Error('auth_qr_actor_not_registered');
          const status = await actor.health();
          if (status?.ok !== true) throw new Error('auth_qr_health_invalid');
          return { read_rpc: 'pass', schema: status.schema ?? null };
        }),
        probe(async () => {
          const actor = client.readCache?.getOrCreate(RIVET_READ_CACHE_ACTOR_KEY);
          if (!actor) throw new Error('read_cache_actor_not_registered');
          const status = await actor.health();
          if (status?.ok !== true) throw new Error('read_cache_health_invalid');
          return { read_rpc: 'pass', schema: status.schema ?? null };
        }),
      ]);
      counter = counterResult.ok
        ? { status: 'healthy', latency_ms: counterResult.latency_ms, read_rpc: 'pass' }
        : { status: 'unavailable', latency_ms: counterResult.latency_ms, read_rpc: 'fail' };
      journalBuffer = journalResult.ok
        ? { status: 'healthy', latency_ms: journalResult.latency_ms, ...journalResult.value as object }
        : { status: 'unavailable', latency_ms: journalResult.latency_ms };
      demoHub = demoHubResult.ok
        ? { status: 'healthy', latency_ms: demoHubResult.latency_ms, ...demoHubResult.value as object }
        : { status: 'unavailable', latency_ms: demoHubResult.latency_ms };
      restoreCoordinator = restoreResult.ok
        ? { status: 'healthy', latency_ms: restoreResult.latency_ms, ...restoreResult.value as object }
        : { status: 'unavailable', latency_ms: restoreResult.latency_ms };
      authQr = authQrResult.ok
        ? { status: 'healthy', latency_ms: authQrResult.latency_ms, ...authQrResult.value as object }
        : { status: 'unavailable', latency_ms: authQrResult.latency_ms };
      readCache = readCacheResult.ok
        ? { status: 'healthy', latency_ms: readCacheResult.latency_ms, ...readCacheResult.value as object }
        : { status: 'unavailable', latency_ms: readCacheResult.latency_ms };
      const healthyActors = Number(counterResult.ok) + Number(journalResult.ok) + Number(demoHubResult.ok) + Number(restoreResult.ok) + Number(authQrResult.ok) + Number(readCacheResult.ok);
      rivetStatus = healthyActors === 6 ? 'connected' : healthyActors > 0 ? 'partial' : 'unreachable';
    }

    const upstashSelected = String(c.env.CACHE_BACKEND || '').trim().toLowerCase() === 'upstash';
    const redisCredentials = resolveUpstashRedisCredentials(c.env);
    type HealthProbe = {
      attempted: boolean;
      connected: boolean | null;
      latencyMs: number | null;
      category: UpstashFailureCategory | null;
      diagnostic: UpstashDiagnostic;
    };
    const noProbe = (
      reason: UpstashDiagnosticReason,
      credentialSource: UpstashDiagnostic['credentialSource'],
      tokenDetails: Pick<UpstashDiagnostic, 'tokenByteLength' | 'invalidCharacterPosition'> = {},
    ): HealthProbe => ({
      attempted: false,
      connected: null,
      latencyMs: null,
      category: null,
      diagnostic: { stage: 'configuration', httpStatus: null, credentialSource, reason, ...tokenDetails },
    });
    const probeToken = async (
      token: string | null,
      tokenReason: 'token_missing' | 'token_masked' | 'invalid_token_header_chars' | null,
      tokenByteLength?: number,
      invalidCharacterPosition?: number,
    ): Promise<HealthProbe> => {
      if (!redisCredentials.url) {
        const configured = Boolean(token || tokenReason === 'token_masked' || tokenReason === 'invalid_token_header_chars');
        return noProbe(redisCredentials.urlReason || 'url_invalid', configured ? redisCredentials.source : 'none');
      }
      if (!token) {
        const configured = tokenReason === 'token_masked' || tokenReason === 'invalid_token_header_chars';
        return noProbe(tokenReason || 'token_missing', configured ? redisCredentials.source : 'none', {
          ...(tokenByteLength !== undefined ? { tokenByteLength } : {}),
          ...(invalidCharacterPosition !== undefined ? { invalidCharacterPosition } : {}),
        });
      }
      return new UpstashRedisRestCache(
        redisCredentials.url,
        token,
        fetch,
        redisCredentials.source,
      ).probePing();
    };
    const [readWriteProbe, explicitReadProbe] = await Promise.all([
      probeToken(
        redisCredentials.readWriteToken,
        redisCredentials.readWriteReason,
        redisCredentials.readWriteTokenByteLength,
        redisCredentials.readWriteInvalidCharacterPosition,
      ),
      redisCredentials.readTokenMode === 'fallback_rw'
        ? Promise.resolve(null)
        : probeToken(
          redisCredentials.readToken,
          redisCredentials.readTokenReason,
          redisCredentials.readTokenByteLength,
          redisCredentials.readTokenInvalidCharacterPosition,
        ),
    ]);
    // With no read-only binding, the already-verified read/write PING is also
    // the read-probe result; avoid an unnecessary duplicate request.
    const readProbe: HealthProbe = redisCredentials.readTokenMode === 'fallback_rw'
      ? readWriteProbe
      : explicitReadProbe!;
    const readWriteConfigured = Boolean(redisCredentials.url && redisCredentials.readWriteToken);
    const readTokenConfigured = Boolean(redisCredentials.url && redisCredentials.readToken);
    const upstashStatus: 'not_configured' | 'connected' | UpstashFailureCategory = readWriteProbe.connected
      ? 'connected'
      : readWriteProbe.category || 'not_configured';

    const serializeProbe = (probe: HealthProbe, configured: boolean) => ({
      configured,
      attempted: probe.attempted,
      connected: probe.connected,
      status: probe.connected === true ? 'connected' : probe.category || 'not_configured',
      failure_category: probe.category,
      latency_ms: probe.latencyMs,
      diagnostic: probe.diagnostic,
    });

    return c.json({
      success: true,
      data: {
        checked_at: checkedAt,
        cache: getCacheMetrics(c.env.CACHE, c.env),
        rivet: {
          selected: isRivetJournalSelected(c.env),
          read_cache_selected: isRivetReadCacheEnabled(c.env),
          configured: Boolean(config),
          connected: rivetStatus === 'connected' || rivetStatus === 'partial',
          status: rivetStatus,
          actors: { counter, journalBuffer, demoHub, restoreCoordinator, authQr, readCache },
        },
        upstash: {
          selected: upstashSelected,
          configured: readWriteConfigured,
          connected: readWriteProbe.connected === true,
          status: upstashStatus,
          failure_category: readWriteProbe.category,
          latency_ms: readWriteProbe.latencyMs,
          credential_source: redisCredentials.source,
          readTokenMode: redisCredentials.readTokenMode,
          diagnostic: readWriteProbe.diagnostic,
          probes: {
            read_write: serializeProbe(readWriteProbe, readWriteConfigured),
            read_only: serializeProbe(readProbe, readTokenConfigured),
          },
        },
      },
    });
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
