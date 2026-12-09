import { RestoreHub } from '../../durable/RestoreHub';
import { runScheduledBackup } from '../../lib/scheduledBackup';

export { RestoreHub };

export default {
  async scheduled(_event: ScheduledController, env: any): Promise<void> {
    await runScheduledBackup(env, { timeoutMs: 20_000, pollIntervalMs: 10 });
  },
};
