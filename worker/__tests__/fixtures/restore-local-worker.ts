import { RestoreHub } from '../../durable/RestoreHub';
import { runDailyBackup } from '../../routes/backups';

// Test-only entry point. Every binding is an ephemeral local Miniflare resource.
export { RestoreHub };
export default {
  async fetch(request: Request, env: { RESTORE_HUB: DurableObjectNamespace; DB: D1Database; IMAGES: R2Bucket; BACKUP_ENCRYPTION_KEY: string }) {
    if (new URL(request.url).pathname === '/test/backup') return Response.json(await runDailyBackup(env, { forceFull: true, consistent: true }));
    const stub = env.RESTORE_HUB.get(env.RESTORE_HUB.idFromName('restore:global'));
    return stub.fetch(request);
  },
};
