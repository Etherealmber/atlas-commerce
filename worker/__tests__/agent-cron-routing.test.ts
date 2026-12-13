import { expect, it, vi } from 'vitest';
import { AGENT_CLEANUP_CRON, DAILY_BUSINESS_CRON, RIVET_WORK_CRON, classifyScheduledJob } from '../lib/agentCronRouting';
import { runScheduledAgentCleanup } from '../lib/agentCleanupScheduled';
import { readFileSync } from 'node:fs';

it('routes frequent Agent cleanup separately from the daily business jobs', () => {
  expect(classifyScheduledJob(AGENT_CLEANUP_CRON)).toBe('agent-cleanup');
  expect(classifyScheduledJob(DAILY_BUSINESS_CRON)).toBe('daily-business');
  expect(classifyScheduledJob(RIVET_WORK_CRON)).toBe('rivet-work');
  expect(classifyScheduledJob('0 */12 * * *')).toBe('unknown');
  expect(classifyScheduledJob('0 * * * *')).toBe('unknown');
  expect(classifyScheduledJob(undefined)).toBe('unknown');
  const config = readFileSync('wrangler.jsonc', 'utf8');
  expect(config).toContain(`"${AGENT_CLEANUP_CRON}"`);
  expect(config).toContain(`"${DAILY_BUSINESS_CRON}"`);
  expect(config).toContain(`"${RIVET_WORK_CRON}"`);
  expect(config).not.toContain('0 */12 * * *');
  const worker = readFileSync('worker/index.ts', 'utf8');
  expect(worker).not.toContain("job === 'database-backup'");
  expect(worker).not.toContain('runScheduledBackup(env)');
  expect(worker).toContain("job === 'rivet-work'");
  expect(worker).toContain('processRivetScheduledWork(env)');
});

it('the frequent pass performs no storage calls before the opt-in', async () => {
  const list = vi.fn();
  expect(await runScheduledAgentCleanup({ ENVIRONMENT: 'production', IMAGES: { list } } as any)).toEqual({ skipped: true });
  expect(list).not.toHaveBeenCalled();
});

it('does not expire history or touch R2 when storage is selected without separate cleanup opt-in', async () => {
  const bucket = { list: vi.fn(), delete: vi.fn() };
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  try {
    for (const env of [
      { ENVIRONMENT: 'production', AGENT_HISTORY_STORAGE: 'supabase' },
      { ENVIRONMENT: 'production', AGENT_HISTORY_STORAGE: 'supabase', AGENT_CLEANUP_ENABLED: '0' },
      { ENVIRONMENT: 'agent-storage-test', AGENT_STORAGE_PREVIEW: '1' },
      { ENVIRONMENT: 'production', AGENT_CLEANUP_ENABLED: '1' },
      { ENVIRONMENT: 'production', AGENT_HISTORY_STORAGE: 'supabase', AGENT_CLEANUP_ENABLED: '1', ATLAS_DEMO: '1' },
    ]) expect(await runScheduledAgentCleanup({ ...env, IMAGES: bucket } as any)).toEqual({ skipped: true });
    expect(fetcher).not.toHaveBeenCalled(); expect(bucket.list).not.toHaveBeenCalled(); expect(bucket.delete).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});
