import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { expect, it } from 'vitest';

it('sends authenticated PING and GET from workerd using a synthetic outbound service', async () => {
  const bundle = await build({ entryPoints: ['worker/__tests__/fixtures/upstash-workerd-worker.ts'], bundle: true, platform: 'browser', format: 'esm', conditions: ['workerd', 'worker', 'browser'], external: ['node:*'], write: false, logLevel: 'silent' });
  const commands: unknown[] = [];
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-01-01', compatibilityFlags: ['nodejs_compat'],
    bindings: { UPSTASH_REDIS_REST_URL: 'https://synthetic.upstash.io', UPSTASH_REDIS_REST_TOKEN: 'synthetic-token' },
    outboundService: async (request: Request) => {
      expect(request.url).toBe('https://synthetic.upstash.io/');
      expect(request.method).toBe('POST');
      expect(request.headers.get('authorization')).toBe('Bearer synthetic-token');
      const command = await request.json() as string[];
      commands.push(command);
      return Response.json({ result: command[0] === 'PING' ? 'PONG' : 'cached-value' });
    },
  }));
  try {
    const response = await mf.dispatchFetch('https://local.test/');
    const text = await response.text();
    expect(response.status, text).toBe(200);
    expect(JSON.parse(text)).toMatchObject({ ping: { connected: true }, value: 'cached-value' });
    expect(commands).toEqual([['PING'], ['GET', 'synthetic-key']]);
  } finally { await mf.dispose(); }
}, 30000);


it('classifies an outbound service failure safely inside workerd', async () => {
  const bundle = await build({ entryPoints: ['worker/__tests__/fixtures/upstash-workerd-worker.ts'], bundle: true, platform: 'browser', format: 'esm', conditions: ['workerd', 'worker', 'browser'], external: ['node:*'], write: false, logLevel: 'silent' });
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-01-01', compatibilityFlags: ['nodejs_compat'],
    bindings: { UPSTASH_REDIS_REST_URL: 'https://synthetic.upstash.io', UPSTASH_REDIS_REST_TOKEN: 'synthetic-token' },
    // Miniflare converts a rejected outbound service into an HTTP 500.
    outboundService: async () => { throw new TypeError('synthetic-token private'); },
  }));
  try {
    const response = await mf.dispatchFetch('https://local.test/?probe=1');
    const text = await response.text();
    expect(response.status, text).toBe(200);
    expect(JSON.parse(text).ping).toMatchObject({ connected: false, category: 'http_error', diagnostic: { stage: 'upstash_http', reason: 'upstream_http_error' } });
    expect(text).not.toContain('synthetic-token');
    expect(text).not.toContain('synthetic.upstash.io');
  } finally { await mf.dispose(); }
}, 30000);
