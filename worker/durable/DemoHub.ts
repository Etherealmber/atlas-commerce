/**
 * DemoHub — one SQLite-backed Durable Object per demo fingerprint
 * (idFromName('demo:' + fingerprintHash)).
 *
 * It holds a small, self-contained copy of the Atlas schema filled with fake
 * data. The real D1 database is never involved: the Worker swaps `env.DB` for
 * a proxy (worker/lib/demo/demoD1.ts) that forwards every statement here.
 *
 * Lifecycle:
 *   POST /session → fresh sandbox (wipe + migrations) or resume; a new
 *                   generation starts immediately after idle expiry.
 *   POST /seeded  → marks the fake data as inserted.
 *   POST /query | /batch | /exec → D1-shaped execution and sliding idle alarm.
 *   alarm()       → after 15 minutes without demo activity, wipes the sandbox.
 */
import { DEMO_MIGRATIONS } from '../lib/demo/migrations';
import { decideDemoSession, DEMO_IDLE_MS, DEMO_IDLE_MINUTES, DEMO_LEGACY_R2_RETENTION_MS, type DemoMeta } from '../lib/demo/policy';
import {
  encodeResult,
  execScript,
  runBatch,
  runStatement,
  type SqlBackend,
  type SqlValue,
  type WireStatement,
} from '../lib/demo/sqlEngine';

const META_KEY = 'demo:meta';

export function durableSqlBackend(state: DurableObjectState): SqlBackend {
  const sql = (state.storage as any).sql;
  return {
    run(query: string, params: SqlValue[]) {
      const cursor = sql.exec(query, ...params);
      const rows = [...cursor.raw()] as SqlValue[][];
      return { columns: [...(cursor.columnNames || [])], rows };
    },
    transaction<T>(fn: () => T): T {
      return (state.storage as any).transactionSync(fn);
    },
  };
}

/** Replays every bundled migration on an empty sandbox. */
export function applyDemoMigrations(backend: SqlBackend): string[] {
  const errors: string[] = [];
  for (const m of DEMO_MIGRATIONS) {
    const r = execScript(backend, m.sql, { tolerant: true });
    for (const e of r.errors) errors.push(`${m.name}: ${e}`);
  }
  return errors;
}

export class DemoHub {
  private meta: DemoMeta | null | undefined;
  private idleDeadlineQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: { IMAGES?: R2Bucket },
  ) {}

  private async loadMeta(): Promise<DemoMeta | null> {
    if (this.meta === undefined) this.meta = ((await this.state.storage.get<DemoMeta>(META_KEY)) || null);
    return this.meta;
  }

  /** The single Durable Object alarm is the authoritative sliding idle deadline. */
  private async currentMeta(): Promise<DemoMeta | null> {
    const meta = await this.loadMeta();
    if (!meta) return null;
    const alarm = await this.state.storage.getAlarm();
    return alarm === null ? meta : { ...meta, expires_at: alarm };
  }

  /** Serialize alarm extension against other queries and the alarm callback. */
  private async withIdleDeadlineLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.idleDeadlineQueue;
    let release!: () => void;
    this.idleDeadlineQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await fn(); } finally { release(); }
  }

  private refreshIdleDeadline(expectedGeneration?: number): Promise<number | null> {
    return this.withIdleDeadlineLock(async () => {
      const meta = await this.loadMeta();
      if (!meta || meta.wiped || (expectedGeneration !== undefined && meta.gen !== expectedGeneration)) return null;
      const existing = await this.state.storage.getAlarm();
      const now = Date.now();
      if (now >= (existing ?? meta.expires_at)) return null;
      const expiresAt = now + DEMO_IDLE_MS;
      await this.state.storage.setAlarm(expiresAt);
      return expiresAt;
    });
  }

  private async saveMeta(meta: DemoMeta): Promise<void> {
    this.meta = meta;
    await this.state.storage.put(META_KEY, meta);
  }

  private async wipe(): Promise<void> {
    const keep = await this.loadMeta();
    await this.state.storage.deleteAll();
    if (keep) await this.saveMeta(keep);
  }

  private json(data: unknown, status = 200, extraHeaders?: HeadersInit): Response {
    const headers = new Headers(extraHeaders);
    headers.set('Content-Type', 'application/json');
    return new Response(JSON.stringify(data), { status, headers });
  }

  private publicMeta(meta: DemoMeta) {
    return {
      gen: meta.gen,
      started_at: meta.started_at,
      expires_at: meta.expires_at,
      idle_minutes: DEMO_IDLE_MINUTES,
      seeded: meta.seeded,
      wiped: !!meta.wiped,
    };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const now = Date.now();
    const path = url.pathname;

    if (request.method === 'POST' && path.endsWith('/session')) {
      const result = await this.withIdleDeadlineLock(async () => {
        const startedAt = Date.now();
        const meta = await this.currentMeta();
        const decision = decideDemoSession(meta, startedAt);
        if (decision.action === 'active' && meta) {
          const expiresAt = startedAt + DEMO_IDLE_MS;
          const refreshed: DemoMeta = { ...meta, expires_at: expiresAt };
          await this.state.storage.setAlarm(expiresAt);
          return { body: { ok: true, state: 'active', ...this.publicMeta(refreshed) } };
        }
        await this.state.storage.deleteAll();
        this.meta = null;
        const fresh: DemoMeta = {
          started_at: startedAt,
          expires_at: startedAt + DEMO_IDLE_MS,
          gen: (meta?.gen || 0) + 1,
          seeded: false,
        };
        const errors = applyDemoMigrations(durableSqlBackend(this.state));
        await this.saveMeta(fresh);
        await this.state.storage.setAlarm(fresh.expires_at);
        return { body: { ok: true, state: 'new', migration_errors: errors.slice(0, 5), ...this.publicMeta(fresh) } };
      });
      return this.json(result.body);
    }

    if (request.method === 'POST' && path.endsWith('/seeded')) {
      const meta = await this.loadMeta();
      if (meta) await this.saveMeta({ ...meta, seeded: true });
      const alarm = await this.state.storage.getAlarm();
      return this.json({ ok: true, expires_at: alarm ?? meta?.expires_at ?? null });
    }

    // A dedicated cron-only object incrementally removes old R2 demo objects
    // written before demo storage moved into the expiring SQLite sandbox.
    if (request.method === 'POST' && path.endsWith('/legacy-r2-cleanup')) {
      if (!this.env.IMAGES) return this.json({ ok: false }, 503);
      const cursor = await this.state.storage.get<string>('legacy-r2-cursor');
      const page = await this.env.IMAGES.list({ prefix: 'demo/', limit: 500, ...(cursor ? { cursor } : {}) });
      const keys = page.objects.filter(o => /^demo\/[a-f0-9]{16,64}:\d+\//.test(o.key) && o.uploaded && o.uploaded.getTime() < now - DEMO_LEGACY_R2_RETENTION_MS).map(o => o.key);
      if (keys.length) await this.env.IMAGES.delete(keys);
      if (page.truncated && page.cursor) {
        if (page.cursor !== cursor) await this.state.storage.put('legacy-r2-cursor', page.cursor);
      } else if (cursor) {
        // Avoid a durable row write every 15-minute sweep when no cursor exists.
        await this.state.storage.delete('legacy-r2-cursor');
      }
      return this.json({ ok: true, deleted: keys.length, truncated: page.truncated });
    }

    if (request.method === 'POST' && path.endsWith('/ip-quota')) {
      // Separate instance per network (demo-ip:<hash>): caps new sandboxes/day.
      const body = (await request.json().catch(() => ({}))) as { max?: number };
      const max = Math.max(1, Number(body.max) || 8);
      const day = new Date(now).toISOString().slice(0, 10);
      const rec = ((await this.state.storage.get<{ day: string; count: number }>('ipq')) || { day, count: 0 });
      const cur = rec.day === day ? rec.count : 0;
      if (cur >= max) return this.json({ ok: false, count: cur });
      await this.state.storage.put('ipq', { day, count: cur + 1 });
      return this.json({ ok: true, count: cur + 1 });
    }

    if (request.method === 'POST' && path.endsWith('/touch')) {
      const generationHeader = request.headers.get('X-Demo-Generation');
      const generation = generationHeader === null ? NaN : Number(generationHeader);
      if (!Number.isInteger(generation) || generation < 1) return this.json({ ok: false, expired: true }, 410);
      const expiresAt = await this.refreshIdleDeadline(generation);
      if (expiresAt === null) return this.json({ ok: false, expired: true }, 410);
      return this.json({ ok: true, expires_at: expiresAt, server_now: Date.now() }, 200, { 'X-Demo-Expires-At': String(expiresAt) });
    }

    if (request.method === 'GET' && path.endsWith('/status')) {
      const meta = await this.currentMeta();
      return this.json({ ok: true, meta: meta ? this.publicMeta(meta) : null, now });
    }

    if (request.method === 'POST' && (path.endsWith('/query') || path.endsWith('/batch') || path.endsWith('/exec'))) {
      const meta = await this.currentMeta();
      if (!meta || meta.wiped || now >= meta.expires_at) return this.json({ ok: false, expired: true }, 410);
      const body = (await request.json().catch(() => ({}))) as any;
      // Recheck after consuming the body; a delayed request must never write
      // into an expired or later generation's sandbox.
      const generation = request.headers.get('X-Demo-Generation');
      const current = await this.currentMeta();
      if (!current || current.wiped || Date.now() >= current.expires_at || (generation !== null && Number(generation) !== current.gen)) return this.json({ ok: false, expired: true }, 410);

      // The alarm is the durable idle deadline. Refreshing it avoids a separate
      // SQLite row write per query while still making the reset survive eviction.
      const expiresAt = await this.refreshIdleDeadline(generation === null ? undefined : Number(generation));
      if (expiresAt === null) return this.json({ ok: false, expired: true }, 410);
      const headers = { 'X-Demo-Expires-At': String(expiresAt) };
      const backend = durableSqlBackend(this.state);
      try {
        if (path.endsWith('/query')) {
          const stmt = body as WireStatement;
          return this.json({ ok: true, result: encodeResult(runStatement(backend, String(stmt.sql || ''), stmt.params || [])) }, 200, headers);
        }
        if (path.endsWith('/batch')) {
          const list = (Array.isArray(body.statements) ? body.statements : []) as WireStatement[];
          return this.json({ ok: true, results: runBatch(backend, list).map(encodeResult) }, 200, headers);
        }
        const r = backend.transaction(() => execScript(backend, String(body.sql || '')));
        return this.json({ ok: true, count: r.count }, 200, headers);
      } catch (e) {
        // Internal hop (Worker → this DO only). Forward the SQLite message, never
        // the error object / stack: demoD1 rethrows it as a D1 error so app code
        // matching « no such table », « UNIQUE constraint failed »… behaves the
        // same as on real D1.
        const message = e instanceof Error && typeof e.message === 'string' ? e.message.slice(0, 300) : 'SQL error';
        return this.json({ ok: false, error: message }, 200, headers);
      }
    }

    return this.json({ ok: false, error: 'not_found' }, 404);
  }

  /** On idle expiry, drop the sandbox database and retain only its generation metadata. */
  async alarm(): Promise<void> {
    await this.withIdleDeadlineLock(async () => {
      const meta = await this.loadMeta();
      if (!meta || meta.wiped) return;
      const alarm = await this.state.storage.getAlarm();
      const expiresAt = alarm ?? meta.expires_at;
      if (Date.now() < expiresAt) {
        await this.state.storage.setAlarm(expiresAt);
        return;
      }
      await this.wipe();
      await this.saveMeta({ ...meta, expires_at: expiresAt, wiped: true, seeded: false });
    });
  }
}
