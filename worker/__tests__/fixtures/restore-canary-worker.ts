import { Hono } from 'hono';
import { registerProductsScanRoutes } from '../../routes/productsScan';
import { getCacheGen } from '../../lib/cache';
import restoreWorker from './restore-local-worker';

// Test-only metrics: collect fixed diagnostic codes, never inputs or hashes.
const counters = { MATCH: 0, MISMATCH: 0, FALLBACK: 0 };
const info = console.info.bind(console);
console.info = (...args: unknown[]) => {
  const entry = args[1] as { check?: string; code?: string } | undefined;
  if (args[0] === '[rust-guard]' && entry?.check === 'backup_snapshot_digest_v1' && (entry.code === 'MATCH' || entry.code === 'MISMATCH' || entry.code === 'FALLBACK')) counters[entry.code]++;
  info(...args);
};
const app = new Hono<any>();
registerProductsScanRoutes(app, { sessionUserFromHeader: (value: string) => ({ role: value || 'user' }), refreshLimitGate: () => null } as any);
export default {
  async fetch(request: Request, env: any, ctx: ExecutionContext): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/test/canary-generation') return Response.json({ generation: await getCacheGen(env.CACHE, env) });
    if (path === '/test/canary-counters') return Response.json(counters);
    if (path === '/api/products') return app.fetch(request, env, ctx);
    return restoreWorker.fetch(request, env, ctx);
  },
};
