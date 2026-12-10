import { RestoreHub } from '../../durable/RestoreHub';
import { runScheduledBackup } from '../../lib/scheduledBackup';

export { RestoreHub };

/** Test-only HTTP shim for the optional bounded supervisor; production scheduling is external. */
export default {
  async fetch(request: Request, env: any): Promise<Response> {
    if (new URL(request.url).pathname !== '/__test/scheduled-backup' || request.method !== 'POST') {
      return new Response('Not found', { status: 404 });
    }
    try {
      const job = await runScheduledBackup(env, { timeoutMs: 20_000, pollIntervalMs: 10 });
      return Response.json({ success: true, data: job });
    } catch {
      return Response.json({ success: false, code: 'BACKUP_SCHEDULED_JOB_FAILED' }, { status: 503 });
    }
  },
};
