import { afterAll, expect, it } from 'vitest';
import { Hono } from 'hono';
import { setup } from 'rivetkit';
import { setupTest } from 'rivetkit/test';
import { demoHub } from '../../services/rivet-actors/demo-hub.js';
import { registerAuthRoutes } from '../routes/authRoutes';
import {
  clientIp, ensureSecurityTables, generateOTP, getConfig, getOwnerUsername, getPassword, getReputation,
  isRateLimited, makeTokenV2, normalizePassword, parseToken, passwordsMatch, recordLogin, trustDevice,
  verifyUserPassword, writeAudit,
} from '../lib/authHelpers';
import { handleDemoRequest } from '../lib/demo/gateway';
import type { DemoRivetClient } from '../lib/demo/rivet';

const registry = setup({ use: { demoHub: demoHub as any } });

// Stop the managed local engine while this worker is still alive so the next
// test file does not find a lingering engine process or storage lock.
afterAll(async () => { await registry.shutdown(); });

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

it('completes test/test login through the Worker demo gateway and Rivet SQLite adapter', async (ctx) => {
  const { client } = await setupTest(ctx, registry);
  const fingerprint = `rivet-login-${crypto.randomUUID()}`;
  const fpHash = (await sha256Hex(`atlas-demo-fingerprint|fp:${fingerprint}`)).slice(0, 32);
  const app = new Hono<any>();
  registerAuthRoutes(app as any, {
    authFailReason: async () => 'ok', clientIp, credentialAttemptGate: async () => null,
    derivePbkdf2Bits: async () => '', ensureSecurityTables, generateOTP, getConfig, getOwnerUsername,
    getPassword, getReputation, isModernPasswordHash: () => true, isNativeAuthRequest: () => true,
    isRateLimited, makeTokenV2, nativeCurrentIdentity: async () => null, normalizePassword, otpEmailHTML: () => '',
    parseToken, passwordsMatch, recordLogin, resolveUserProfileAvatar: async () => null,
    secretMaterialForUsername: async () => null, sendOtpMail: async () => ({ ok: true }),
    sessionUserFromHeader: async () => null, trustDevice, upgradeUserPasswordHash: async () => '',
    verifyTurnstile: async () => ({ ok: true }), verifyUserPassword, writeAudit,
  } as any);

  const env = { JWT_SECRET: 'integration-test-only', RIVET_TOKEN: 'integration-test-only', SEED_DEMO: 'true' } as any;
  const request = new Request('https://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Device-Fingerprint': fingerprint },
    body: JSON.stringify({ username: 'test', password: 'test', fingerprint }),
  });
  const response = await handleDemoRequest(
    request,
    env,
    {} as ExecutionContext,
    (req, demoEnv, demoCtx) => app.fetch(req, demoEnv, demoCtx),
    async () => ({ ok: true }),
    undefined,
    () => client as unknown as DemoRivetClient,
  );

  if (!response) throw new Error('Expected the Worker demo gateway to return a Response');
  expect(response.status).toBe(200);
  const body = await response.json() as Record<string, any>;
  expect(body).toMatchObject({
    success: true,
    needs_otp: false,
    trusted_device: true,
    username: 'test',
    demo: { active: true, state: 'new', minutes: 15 },
  });
  expect(String(body.token)).toMatch(/^atlasdemo\./);

  const actor: any = client.demoHub.getOrCreate([`demo:${fpHash}`]);
  expect(await actor.status()).toMatchObject({ ok: true, meta: { seeded: true } });
});
