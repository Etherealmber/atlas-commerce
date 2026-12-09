import { beforeEach, describe, expect, it, vi } from 'vitest';

const { executeCronBackup } = vi.hoisted(() => ({ executeCronBackup: vi.fn() }));
vi.mock('../routes/backups', () => ({ executeCronBackup }));

import { RestoreHub } from '../durable/RestoreHub';

describe('Durable Object cron backup alarm recovery', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('resumes a durably-running job when alarm completion storage failed and workerd retries', async () => {
    const store = new Map<string, any>();
    let failTerminalWrites = true;
    const state = {
      blockConcurrencyWhile: async (fn: () => Promise<unknown>) => fn(),
      storage: {
        get: async (key: string) => store.get(key),
        put: async (key: string, value: any) => {
          if (key === 'cron_job' && (value.status === 'ok' || value.status === 'failed') && failTerminalWrites) throw new Error('simulated storage interruption');
          store.set(key, structuredClone(value));
        },
        setAlarm: async () => {},
      },
    };
    const hub = new RestoreHub(state as any, {} as any);
    executeCronBackup.mockResolvedValue({ success: true, skipped: false, bytes: 64, backup_id: 'private-object-key' });

    const accepted = await hub.fetch(new Request('https://cron-backup/cron-backup/start', { method: 'POST', body: JSON.stringify({ force: false }) }));
    expect(accepted.status).toBe(200);
    await expect(hub.alarm()).rejects.toThrow('simulated storage interruption');
    const interrupted = store.get('cron_job');
    expect(interrupted).toMatchObject({ status: 'running', attempts: 1 });

    failTerminalWrites = false;
    await hub.alarm();
    expect(executeCronBackup).toHaveBeenCalledTimes(2);
    expect(store.get('cron_job')).toMatchObject({ id: interrupted.id, status: 'ok', attempts: 2 });
    expect(store.get('cron_job').started_at).toBe(interrupted.started_at);
  });
});
