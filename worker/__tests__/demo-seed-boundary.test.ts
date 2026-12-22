import { expect, it, vi } from 'vitest';
import { seedDemoData } from '../lib/demo/seed';

it('refuses to seed an ordinary D1 binding before issuing any statements', async () => {
  const prepare = vi.fn();
  await expect(seedDemoData({ prepare } as unknown as D1Database)).rejects.toThrow('DEMO_SEED_REQUIRES_SANDBOX');
  expect(prepare).not.toHaveBeenCalled();
});

it('defaults production and unknown environments to no seeding', async () => {
  const { demoSeedEnabled } = await import('../lib/demo/policy');
  expect(demoSeedEnabled({})).toBe(false);
  expect(demoSeedEnabled({ APP_ENV: 'production' })).toBe(false);
  expect(demoSeedEnabled({ APP_ENV: 'production', SEED_DEMO: 'true' })).toBe(true);
  expect(demoSeedEnabled({ APP_ENV: 'development', SEED_DEMO: 'false' })).toBe(false);
  expect(demoSeedEnabled({ APP_ENV: 'development' })).toBe(true);
});
