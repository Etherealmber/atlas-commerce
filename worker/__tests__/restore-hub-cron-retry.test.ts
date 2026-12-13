import { beforeEach, describe, expect, it, vi } from 'vitest';

const { executeCronBackup } = vi.hoisted(() => ({ executeCronBackup: vi.fn() }));
vi.mock('../routes/backups', () => ({ executeCronBackup }));

import { RestoreHub } from '../durable/RestoreHub';

function stateFor(store: Map<string, any>, put: (key: string, value: any) => Promise<void>) {
  const storage = {
    get: async (key: string) => store.get(key),
    put,
    setAlarm: async () => {},
    transaction: async (fn: (txn: any) => Promise<unknown>) => fn({
      get: async (key: string) => store.get(key),
      put,
      setAlarm: async () => {},
    }),
  };
  return { storage, blockConcurrencyWhile: async (fn: () => Promise<unknown>) => fn() };
}

describe('Durable Object cron backup alarm recovery', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('resumes a durably-running job when terminal status writes fail and workerd retries', async () => {
    const store = new Map<string, any>();
    let failTerminalWrites = true;
    const put = async (key: string, value: any) => {
      if (key === 'cron_job' && (value.status === 'ok' || value.status === 'failed') && failTerminalWrites) throw new Error('simulated storage interruption');
      store.set(key, structuredClone(value));
    };
    const hub = new RestoreHub(stateFor(store, put) as any, {} as any);
    executeCronBackup.mockResolvedValue({ success: true, skipped: false, snapshot_written: true, skip_reason: null, bytes: 64, changed_tables: 3, backup_id: 'private-object-key', data: { key: 'private-object-key' } });

    const accepted = await hub.fetch(new Request('https://cron-backup/cron-backup/start', { method: 'POST', body: JSON.stringify({ force: false }) }));
    expect(accepted.status).toBe(200);
    await expect(hub.alarm()).rejects.toThrow('BACKUP_STORAGE_UNAVAILABLE');
    const interrupted = store.get('cron_job');
    expect(interrupted).toMatchObject({ status: 'running', attempts: 1 });

    failTerminalWrites = false;
    await hub.alarm();
    expect(executeCronBackup).toHaveBeenCalledTimes(2);
    expect(store.get('cron_job')).toMatchObject({
      id: interrupted.id, status: 'ok', attempts: 2,
      result: { success: true, snapshot_written: true, skip_reason: null, bytes: 64, changed_tables: 3 },
    });
    expect(store.get('cron_job').started_at).toBe(interrupted.started_at);
    expect(JSON.stringify(store.get('cron_job'))).not.toMatch(/backup_id|private-object-key|\"data\"/);
  });

  it('rethrows when both the running-state write and sanitized failed-state fallback fail', async () => {
    const store = new Map<string, any>();
    let failStatusWrites = true;
    const put = async (key: string, value: any) => {
      if (key === 'cron_job' && (value.status === 'running' || value.status === 'failed') && failStatusWrites) throw new Error('simulated storage interruption');
      store.set(key, structuredClone(value));
    };
    const hub = new RestoreHub(stateFor(store, put) as any, {} as any);
    const accepted = await hub.fetch(new Request('https://cron-backup/cron-backup/start', { method: 'POST', body: '{}' }));
    const queued = await accepted.json() as any;

    await expect(hub.alarm()).rejects.toThrow('BACKUP_STORAGE_UNAVAILABLE');
    expect(store.get('cron_job')).toMatchObject({ id: queued.data.id, status: 'queued', attempts: 0 });
    expect(executeCronBackup).not.toHaveBeenCalled();

    failStatusWrites = false;
    await hub.alarm();
    expect(executeCronBackup).toHaveBeenCalledOnce();
    expect(store.get('cron_job')).toMatchObject({ id: queued.data.id, status: 'ok', attempts: 1 });
  });

  it('returns normally when the sanitized failed state is persisted after a running-state write failure', async () => {
    const store = new Map<string, any>();
    let failRunningOnce = true;
    const put = async (key: string, value: any) => {
      if (key === 'cron_job' && value.status === 'running' && failRunningOnce) {
        failRunningOnce = false;
        throw new Error('simulated storage interruption');
      }
      store.set(key, structuredClone(value));
    };
    const hub = new RestoreHub(stateFor(store, put) as any, {} as any);
    const accepted = await hub.fetch(new Request('https://cron-backup/cron-backup/start', { method: 'POST', body: '{}' }));
    const queued = await accepted.json() as any;

    await expect(hub.alarm()).resolves.toBeUndefined();
    expect(store.get('cron_job')).toMatchObject({ id: queued.data.id, status: 'failed', error: 'BACKUP_STORAGE_UNAVAILABLE', attempts: 1 });
    expect(executeCronBackup).not.toHaveBeenCalled();
  });

  it('keeps a resumed attempt live and prevents its terminal write from replacing a newer job', async () => {
    const store = new Map<string, any>();
    const firstStart = new Date(Date.now() - 40 * 60_000).toISOString();
    store.set('cron_job', {
      id: 'cron-resumed', status: 'running', queued_at: firstStart, started_at: firstStart,
      attempt_started_at: firstStart, attempts: 1,
    });
    const put = async (key: string, value: any) => { store.set(key, structuredClone(value)); };
    const hub = new RestoreHub(stateFor(store, put) as any, {} as any);
    let resolveBackup!: (value: any) => void;
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    executeCronBackup.mockImplementationOnce(() => new Promise(resolve => { resolveBackup = resolve; markStarted(); }));

    const alarm = hub.alarm();
    await started;
    const resumed = store.get('cron_job');
    expect(resumed).toMatchObject({ id: 'cron-resumed', status: 'running', attempts: 2, started_at: firstStart });
    expect(Date.parse(resumed.attempt_started_at)).toBeGreaterThan(Date.parse(firstStart));

    const competingRequest = await hub.fetch(new Request('https://cron-backup/cron-backup/start', { method: 'POST', body: '{}' }));
    expect(await competingRequest.json()).toMatchObject({ success: true, already_running: true, data: { id: 'cron-resumed' } });

    const replacement = { id: 'cron-replacement', status: 'queued', queued_at: new Date().toISOString(), attempts: 0 };
    store.set('cron_job', replacement);
    resolveBackup({ success: true, skipped: false, snapshot_written: true, bytes: 32 });
    await alarm;
    expect(store.get('cron_job')).toEqual(replacement);
    const status = await hub.fetch(new Request('https://cron-backup/cron-backup/status'));
    expect(await status.json()).toMatchObject({ success: true, data: { id: 'cron-replacement', status: 'queued' } });
  });
});
