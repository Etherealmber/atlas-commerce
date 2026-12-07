import { Hono } from 'hono';
import { RestoreHub } from '../../durable/RestoreHub';
import { registerBackupRoutes, runDailyBackup, createPreRestoreBackupEvidence } from '../../routes/backups';

// Test-only entry point. Every binding is an ephemeral local Miniflare resource.
// Authorization and auditing are deliberately stubbed; this is not an auth test.
const app = new Hono<any>();
registerBackupRoutes(app, {
  requireOwner: () => ({ ok: true, username: 'synthetic-owner' }),
  hmacSha256Hex: async () => '', writeAudit: async () => {},
  purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }),
});
export { RestoreHub };
export default {
  async fetch(request: Request, env: { RESTORE_HUB: DurableObjectNamespace; DB: D1Database; IMAGES: R2Bucket; BACKUP_ENCRYPTION_KEY: string }, ctx: ExecutionContext) {
    const path = new URL(request.url).pathname;
    if (path === '/test/safety') return Response.json(await createPreRestoreBackupEvidence(env, 'synthetic-owner'));
    if (path === '/test/backup') return Response.json(await runDailyBackup(env, { forceFull: true, consistent: true }));
    if (path.startsWith('/api/')) return app.fetch(request, env, ctx);
    const stub = env.RESTORE_HUB.get(env.RESTORE_HUB.idFromName('restore:global'));
    return stub.fetch(request);
  },
};
