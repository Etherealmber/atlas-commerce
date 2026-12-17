import type { Env } from '../../env';
import { DEMO_LEGACY_R2_RETENTION_MS } from './policy';
import { createDemoRivetClient, demoHubActor, type DemoRivetClientFactory } from './rivet';

const LEGACY_DEMO_KEY = /^demo\/[a-f0-9]{16,64}:\d+\//;

/** Bounded cleanup for old demo objects written before the Rivet SQLite sandbox. */
export async function cleanupLegacyDemoR2(
  env: Env,
  createClientFactory?: DemoRivetClientFactory,
): Promise<{ skipped: boolean; deleted: number; truncated: boolean }> {
  if (!env.IMAGES) return { skipped: true, deleted: 0, truncated: false };
  const client = createDemoRivetClient(env, createClientFactory);
  if (!client) return { skipped: true, deleted: 0, truncated: false };

  const cursorActor = demoHubActor(client, 'demo-legacy-cleanup');
  const saved = await cursorActor.getLegacyCleanupCursor();
  const cursor = typeof saved?.cursor === 'string' ? saved.cursor : undefined;
  const page = await env.IMAGES.list({ prefix: 'demo/', limit: 500, ...(cursor ? { cursor } : {}) });
  const cutoff = Date.now() - DEMO_LEGACY_R2_RETENTION_MS;
  const keys = page.objects
    .filter(object => LEGACY_DEMO_KEY.test(object.key) && object.uploaded && object.uploaded.getTime() < cutoff)
    .map(object => object.key);

  // Advance only after deletes succeed so an outage retries the same page.
  if (keys.length) await env.IMAGES.delete(keys);
  if (page.truncated && page.cursor) {
    if (page.cursor !== cursor) await cursorActor.setLegacyCleanupCursor({ cursor: page.cursor });
  } else if (cursor) {
    await cursorActor.setLegacyCleanupCursor({ cursor: null });
  }

  return { skipped: false, deleted: keys.length, truncated: !!page.truncated };
}
