import { describe, expect, it, vi } from 'vitest';
import { runScheduledBackup } from '../lib/scheduledBackup';

function envFor(states: Array<Record<string, unknown>>, uploaded: Date | null = null) {
  const starts: Array<Record<string, unknown>> = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/start')) {
      starts.push(JSON.parse(String(init?.body || '{}')));
      return Response.json({ success: true, data: { id: 'scheduled-1', status: 'queued', queued_at: new Date(0).toISOString() } });
    }
    const state = states.shift() || { success: true, data: { id: 'scheduled-1', status: 'running' } };
    return Response.json(state);
  });
  const stub = { fetch };
  const env = {
    RESTORE_HUB: { idFromName: (name: string) => name, get: () => stub },
    IMAGES: { head: async () => uploaded ? { uploaded } : null },
  } as any;
  return { env, fetch, starts };
}

describe('Cloudflare scheduled backup supervisor', () => {
  it('waits for terminal success after enqueue and schedules a real backup when due', async () => {
    const { env, fetch, starts } = envFor([
      { success: true, data: { id: 'scheduled-1', status: 'queued' } },
      { success: true, data: { id: 'scheduled-1', status: 'running' } },
      { success: true, data: { id: 'scheduled-1', status: 'ok', attempts: 1, result: { skipped: false } } },
    ]);
    const completed = await runScheduledBackup(env, { pollIntervalMs: 1, sleep: async () => {} });
    expect(completed).toMatchObject({ id: 'scheduled-1', status: 'ok' });
    expect(starts).toEqual([{ force: false, skip_backup: false }]);
    expect(fetch).toHaveBeenCalledTimes(4); // enqueue plus queued, running, and terminal status
  });

  it('does not convert an accepted job into Cron success when the durable job fails', async () => {
    const { env } = envFor([
      { success: true, data: { id: 'scheduled-1', status: 'queued' } },
      { success: true, data: { id: 'scheduled-1', status: 'failed', error: 'private R2 path and credentials' } },
    ]);
    await expect(runScheduledBackup(env, { pollIntervalMs: 1, sleep: async () => {} }))
      .rejects.toThrow('BACKUP_SCHEDULED_JOB_FAILED');
  });

  it('fails on a missing or mismatched completion record instead of reporting a false pass', async () => {
    const missing = envFor([{ success: true, data: null }]);
    await expect(runScheduledBackup(missing.env, { pollIntervalMs: 1, sleep: async () => {} }))
      .rejects.toThrow('BACKUP_STATUS_UNAVAILABLE');
    const mismatched = envFor([{ success: true, data: { id: 'different-job', status: 'ok' } }]);
    await expect(runScheduledBackup(mismatched.env, { pollIntervalMs: 1, sleep: async () => {} }))
      .rejects.toThrow('BACKUP_STATUS_UNAVAILABLE');
    await expect(runScheduledBackup({ IMAGES: { head: async () => null } } as any))
      .rejects.toThrow('BACKUP_QUEUE_UNAVAILABLE');
  });

  it('times out a job that stays queued or running', async () => {
    const { env } = envFor([]);
    let clock = 0;
    await expect(runScheduledBackup(env, {
      timeoutMs: 5,
      pollIntervalMs: 3,
      now: () => clock,
      sleep: async ms => { clock += ms; },
    })).rejects.toThrow('BACKUP_SCHEDULED_JOB_TIMEOUT');
  });

  it('includes enqueue time in the deadline', async () => {
    let clock = 0;
    let statusRequests = 0;
    const hub = { fetch: vi.fn(async (url: string) => {
      if (url.endsWith('/start')) {
        clock = 5;
        return Response.json({ success: true, data: { id: 'scheduled-1', status: 'queued' } });
      }
      statusRequests++;
      return Response.json({ success: true, data: { id: 'scheduled-1', status: 'ok' } });
    }) };
    const env = {
      RESTORE_HUB: { idFromName: () => 'cron-backup', get: () => hub },
      IMAGES: { head: async () => null },
    } as any;
    await expect(runScheduledBackup(env, { timeoutMs: 5, now: () => clock, sleep: async () => {} }))
      .rejects.toThrow('BACKUP_SCHEDULED_JOB_TIMEOUT');
    expect(statusRequests).toBe(0);
  });

  it('does not report an `ok` status returned after the deadline as success', async () => {
    let clock = 0;
    let statusRequests = 0;
    const hub = { fetch: vi.fn(async (url: string) => {
      if (url.endsWith('/start')) return Response.json({ success: true, data: { id: 'scheduled-1', status: 'queued' } });
      statusRequests++;
      clock = 5;
      return Response.json({ success: true, data: { id: 'scheduled-1', status: 'ok' } });
    }) };
    const env = {
      RESTORE_HUB: { idFromName: () => 'cron-backup', get: () => hub },
      IMAGES: { head: async () => null },
    } as any;
    await expect(runScheduledBackup(env, { timeoutMs: 5, now: () => clock, sleep: async () => {} }))
      .rejects.toThrow('BACKUP_SCHEDULED_JOB_TIMEOUT');
    expect(statusRequests).toBe(1);
  });

  it('uses the durable R2 run marker to avoid a duplicate within the cooldown', async () => {
    const { env, starts } = envFor([
      { success: true, data: { id: 'scheduled-1', status: 'ok', result: { skipped: true } } },
    ], new Date());
    await runScheduledBackup(env, { pollIntervalMs: 1, sleep: async () => {} });
    expect(starts).toEqual([{ force: false, skip_backup: true }]);
  });
});
