import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { registerAssistRoutes } from '../routes/assist';

afterEach(() => vi.unstubAllGlobals());
it('reports truthful storage capabilities with no stale cache or secrets', async () => {
  const app = new Hono<any>(); registerAssistRoutes(app, {} as any);
  const get = async (env: any) => { const res = await app.request('/api/assist/status', {}, env); return { res, body: await res.json() as any }; };
  const legacy = await get({ ENVIRONMENT: 'production', GROQ_API_KEY: 'private' });
  expect(legacy.body.data.agent_history).toMatchObject({ storage: 'r2', require_expected_version: false, retention_days: null });
  expect(legacy.res.headers.get('cache-control')).toContain('no-store');
  expect(JSON.stringify(legacy.body)).not.toContain('private');
  const production = await get({ ENVIRONMENT: 'production', AGENT_HISTORY_STORAGE: 'supabase' });
  expect(production.body.data.agent_history).toBeNull();
  const env = { ENVIRONMENT: 'production', AGENT_HISTORY_STORAGE: 'supabase', AGENT_HISTORY_CONTRACT_VERIFIED: '1', SUPABASE_JOURNAL_URL: 'https://project.supabase.co', SUPABASE_JOURNAL_SECRET_KEY: 'sb_secret_test', AGENT_HISTORY_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(42))) };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('atlas_agent_get') ? null : [])));
  const beta = await get({ ...env, AGENT_HISTORY_CONTRACT_VERIFIED: undefined, AGENT_HISTORY_BETA_ACCEPTED: '1' });
  expect(beta.body.data.agent_history?.storage).toBe('supabase');
  const ready = await get(env);
  expect(ready.body.data.agent_history).toEqual({ storage: 'supabase', version_type: 'string', require_expected_version: true, retention_days: 30, image_api: 'unavailable', physical_cleanup: 'disabled' });
  const cleanupReady = await get({ ...env, AGENT_CLEANUP_ENABLED: '1' });
  expect(cleanupReady.body.data.agent_history.physical_cleanup).toBe('asynchronous');
  const demo = await get({ ENVIRONMENT: 'production', AGENT_HISTORY_STORAGE: 'supabase', ATLAS_DEMO: '1' });
  expect(demo.body.data.agent_history.storage).toBe('r2');
  const preview = await get({ ...env, ENVIRONMENT: 'agent-storage-test', AGENT_STORAGE_PREVIEW: '1', IMAGES: {} });
  expect(preview.body.data.agent_history.storage).toBe('supabase-preview');
  expect(preview.body.data.agent_history.image_api).toBe('experimental');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })));
  expect((await get(env)).body.data.agent_history).toBeNull();
  expect((await get({ ...env, AGENT_HISTORY_ENCRYPTION_KEY: 'invalid' })).body.data.agent_history).toBeNull();
});

it('selects Supabase in the checked-in production configuration without affecting preview', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync('wrangler.jsonc', 'utf8');
  const production = source.slice(source.indexOf('  "vars": {'), source.indexOf('  "previews": {'));
  const preview = source.slice(source.indexOf('  "previews": {'));
  expect(production).toMatch(/"ENVIRONMENT": "production"/);
  expect(production).toMatch(/"AGENT_HISTORY_STORAGE": "supabase"/);
  expect(production).toMatch(/"AGENT_CLEANUP_ENABLED": "1"/);
  for (const name of ['AGENT_QUOTA_STORAGE','AGENT_QUOTA_ESTIMATION','AGENT_QUOTA_EXISTING_USERS','AGENT_SAFETY_MODERATION','AGENT_HISTORY_BETA_ACCEPTED','AGENT_IMAGE_STORAGE']) expect(production).toContain(`"${name}"`);
  expect(preview).toMatch(/"ENVIRONMENT": "preview"/);
  expect(preview).not.toMatch(/"AGENT_HISTORY_STORAGE"\s*:/);
  expect(preview).not.toMatch(/"AGENT_CLEANUP_ENABLED"\s*:/);
});
