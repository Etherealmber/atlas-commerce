import { describe, expect, it, vi } from 'vitest';
import { runScheduledBackup } from '../lib/scheduledBackup';

function envFor(states: Array<Record<string, unknown>>, uploaded: Date | null = null) {
  const enqueued: Array<Record<string, unknown>> = [];
  const status = vi.fn(async () => {
    const response = states.shift() || { success: true, data: { id: 'scheduled-1', status: 'running' } };
    return { restore: null, backup: response.success === true ? (response.data as any) ?? null : null };
  });
  const actor = {
    enqueueBackup: vi.fn(async (input: Record<string, unknown> = {}) => {
      enqueued.push(input);
      return {
        ok: true,
        already_running: false,
        data: {
          id: 'scheduled-1', status: 'queued', queued_at: new Date(0).toISOString(),
          force: input.force === true, skip_backup: input.skip_backup === true,
        },
      };
    }),
    status,
  };
  const env = {
    IMAGES: { head: async () => uploaded ? { uploaded } : null },
  } as any;
  const options = { createCoordinator: () => actor as any };
  return { env, actor, enqueued, status, options };
}

describe('Rivet scheduled backup supervisor', () => {
  it('waits for terminal success after enqueue and reports only the matching job', async () => {
    const h = envFor([
      { success: true, data: { id: 'scheduled-1', status: 'queued' } },
      { success: true, data: { id: 'scheduled-1', status: 'running' } },
      { success: true, data: { id: 'scheduled-1', status: 'ok', attempts: 1, result: { skipped: false } } },
    ]);
    const completed = await runScheduledBackup(h.env, { ...h.options, pollIntervalMs: 1, sleep: async () => {} });
    expect(completed).toMatchObject({ id: 'scheduled-1', status: 'ok' });
    expect(h.enqueued).toEqual([{ force: false, skip_backup: false }]);
    expect(h.actor.enqueueBackup).toHaveBeenCalledOnce();
    expect(h.status).toHaveBeenCalledTimes(3); // queued, running, then terminal
  });

  it('does not convert an accepted job into Cron success when the durable job fails', async () => {
    const h = envFor([
      { success: true, data: { id: 'scheduled-1', status: 'queued' } },
      { success: true, data: { id: 'scheduled-1', status: 'failed', error: 'private R2 path and credentials' } },
    ]);
    await expect(runScheduledBackup(h.env, { ...h.options, pollIntervalMs: 1, sleep: async () => {} }))
      .rejects.toThrow('BACKUP_SCHEDULED_JOB_FAILED');
  });

  it('fails on a missing or mismatched completion record instead of reporting a false pass', async () => {
    const missing = envFor([{ success: true, data: null }]);
    await expect(runScheduledBackup(missing.env, { ...missing.options, pollIntervalMs: 1, sleep: async () => {} }))
      .rejects.toThrow('BACKUP_STATUS_UNAVAILABLE');
    const mismatched = envFor([{ success: true, data: { id: 'different-job', status: 'ok' } }]);
    await expect(runScheduledBackup(mismatched.env, { ...mismatched.options, pollIntervalMs: 1, sleep: async () => {} }))
      .rejects.toThrow('BACKUP_STATUS_UNAVAILABLE');
    await expect(runScheduledBackup({} as any))
      .rejects.toThrow('BACKUP_QUEUE_UNAVAILABLE');
  });

  it('times out a job that stays queued or running', async () => {
    const h = envFor([]);
    let clock = 0;
    await expect(runScheduledBackup(h.env, {
      ...h.options,
      timeoutMs: 5,
      pollIntervalMs: 3,
      now: () => clock,
      sleep: async ms => { clock += ms; },
    })).rejects.toThrow('BACKUP_SCHEDULED_JOB_TIMEOUT');
  });

  it('includes enqueue time in the deadline', async () => {
    let clock = 0;
    let statusRequests = 0;
    const actor = {
      enqueueBackup: vi.fn(async () => {
        clock = 5;
        return { ok: true, already_running: false, data: { id: 'scheduled-1', status: 'queued' } };
      }),
      status: vi.fn(async () => { statusRequests++; return { restore: null, backup: { id: 'scheduled-1', status: 'ok' } }; }),
    };
    const env = { IMAGES: { head: async () => null } } as any;
    await expect(runScheduledBackup(env, { createCoordinator: () => actor as any, timeoutMs: 5, now: () => clock, sleep: async () => {} }))
      .rejects.toThrow('BACKUP_SCHEDULED_JOB_TIMEOUT');
    expect(statusRequests).toBe(0);
  });

  it('does not report an `ok` status returned after the deadline as success', async () => {
    let clock = 0;
    let statusRequests = 0;
    const actor = {
      enqueueBackup: vi.fn(async () => ({ ok: true, already_running: false, data: { id: 'scheduled-1', status: 'queued' } })),
      status: vi.fn(async () => { statusRequests++; clock = 5; return { restore: null, backup: { id: 'scheduled-1', status: 'ok' } }; }),
    };
    const env = { IMAGES: { head: async () => null } } as any;
    await expect(runScheduledBackup(env, { createCoordinator: () => actor as any, timeoutMs: 5, now: () => clock, sleep: async () => {} }))
      .rejects.toThrow('BACKUP_SCHEDULED_JOB_TIMEOUT');
    expect(statusRequests).toBe(1);
  });

  it('uses the durable R2 run marker to avoid a duplicate within the cooldown', async () => {
    const h = envFor([
      { success: true, data: { id: 'scheduled-1', status: 'ok', result: { skipped: true } } },
    ], new Date());
    await runScheduledBackup(h.env, { ...h.options, pollIntervalMs: 1, sleep: async () => {} });
    expect(h.enqueued).toEqual([{ force: false, skip_backup: true }]);
  });
});
