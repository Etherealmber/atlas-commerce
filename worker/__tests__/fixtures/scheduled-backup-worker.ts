import { processRivetScheduledWork } from '../../lib/restoreJobProcessor';
import { createMemoryRestoreCoordinator } from './memory-restore-coordinator';

const coordinator = createMemoryRestoreCoordinator();
const actorClientFactory = () => ({ restoreCoordinator: { getOrCreate: () => coordinator.actor } }) as any;

/** Test-only Worker shim. D1/R2 are disposable Miniflare bindings; the Actor state is in-memory. */
export default {
  async fetch(request: Request, env: any): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/__test/scheduled-backup-status' && request.method === 'GET') {
      return Response.json({ success: true, data: (await coordinator.actor.status()).backup });
    }
    if (path !== '/__test/scheduled-backup' || request.method !== 'POST') return new Response('Not found', { status: 404 });
    const enqueued = await coordinator.actor.enqueueBackup({ force: false, skip_backup: false });
    if (enqueued.ok !== true || !enqueued.data?.id) return Response.json({ success: false }, { status: 503 });
    await processRivetScheduledWork(env, actorClientFactory);
    const status = await coordinator.actor.status({ backup_id: enqueued.data.id });
    return Response.json({ success: true, data: status.backup });
  },
};
