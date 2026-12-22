import { Hono } from 'hono';
import { registerBackupRoutes, runDailyBackup, createPreRestoreBackupEvidence, enqueueCronBackup } from '../../routes/backups';
import { processRivetScheduledWork } from '../../lib/restoreJobProcessor';
import { createMemoryRestoreCoordinator } from './memory-restore-coordinator';

// Test-only entry point. Every binding is an ephemeral local Miniflare resource;
// this in-memory Actor client stands in for Rivet while D1/R2 remain real.
export const coordinator = createMemoryRestoreCoordinator();
export const actorClientFactory = () => ({ restoreCoordinator: { getOrCreate: () => coordinator.actor } }) as any;
const app = new Hono<any>();
registerBackupRoutes(app, {
  requireOwner: () => ({ ok: true, username: 'synthetic-owner' }),
  hmacSha256Hex: async () => '', writeAudit: async () => {},
  purgeAgentConversationsOlderThan: async () => ({ deleted: 0 }),
  createRestoreCoordinator: () => coordinator.actor,
});

async function startTestRestore(request: Request, env: any): Promise<Response> {
  const body = await request.json().catch(() => ({})) as Record<string, any>;
  const id = String(body.id || '');
  const current = await coordinator.actor.status({ restore_id: id });
  let accepted = current.restore?.id === id && current.restore?.reservation_required === true;
  if (!accepted) {
    const reserved = await coordinator.actor.reserveRestore({ ...body, id, status: 'running', start: false });
    if (reserved.ok !== true) return Response.json({ success: false, code: reserved.code }, { status: 409 });
    accepted = true;
  }
  if (!accepted) return Response.json({ success: false, code: 'RESTORE_RESERVATION_EXPIRED' }, { status: 409 });
  const started = await coordinator.actor.startRestore({ id, patch: body });
  if (started.ok !== true) return Response.json({ success: false, code: started.code }, { status: 409 });
  await processRivetScheduledWork(env, actorClientFactory);
  const status = await coordinator.actor.status({ restore_id: id });
  return Response.json({ success: true, data: status.restore });
}

export default {
  async fetch(request: Request, env: any, _ctx: ExecutionContext): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/test/canary-scheduled') {
      const { job } = await enqueueCronBackup(env, coordinator.actor, false);
      await processRivetScheduledWork(env, actorClientFactory);
      return Response.json((await coordinator.actor.status({ backup_id: job.id })).backup);
    }
    if (path === '/test/safety') return Response.json(await createPreRestoreBackupEvidence(env, 'synthetic-owner'));
    if (path === '/test/backup') return Response.json(await runDailyBackup(env, { forceFull: true, consistent: true }));
    if (path === '/reserve' && request.method === 'PUT') {
      const body = await request.json().catch(() => ({})) as Record<string, any>;
      const result = await coordinator.actor.reserveRestore({ ...body, id: String(body.id || ''), status: 'running', start: false });
      return Response.json({ success: result.ok === true, data: result.data, code: result.code }, { status: result.ok ? 200 : 409 });
    }
    if (path === '/start' && request.method === 'POST') return startTestRestore(request, env);
    if (path.startsWith('/api/')) {
      // Omit the ExecutionContext in this test harness so bootstrap finishes
      // before simulating the minute-trigger consumer.
      const response = await app.fetch(request, env);
      if (path === '/api/admin/backups/restore' && response.ok) await processRivetScheduledWork(env, actorClientFactory);
      return response;
    }
    return new Response('Not found', { status: 404 });
  },
};
