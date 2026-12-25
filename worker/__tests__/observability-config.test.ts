import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

describe('tracked Worker observability', () => {
  it('redacts query strings in Worker logs and traces, including inherited preview settings', () => {
    const result = ts.parseConfigFileTextToJson('wrangler.jsonc', readFileSync('wrangler.jsonc', 'utf8'));
    expect(result.error).toBeUndefined();
    const config = result.config;
    expect(config.observability.redact_query_string).toBe(true);
    expect(config.observability.traces.head_sampling_rate).toBe(0.05);
    expect(config.observability.logs.head_sampling_rate).toBe(1);
    // This repository does not override observability in its preview block.
    expect(config.previews?.observability).toBeUndefined();
  });

  it('moves restore and backup execution to Rivet while preserving published Wrangler migration history', () => {
    const result = ts.parseConfigFileTextToJson('wrangler.jsonc', readFileSync('wrangler.jsonc', 'utf8'));
    expect(result.error).toBeUndefined();
    const config = result.config;
    // Only the DemoHubV2 binding is exposed for the demo fallback path.
    expect(config.durable_objects?.bindings).toEqual([{ name: 'DEMO_HUB', class_name: 'DemoHubV2' }]);
    expect(config.migrations?.map((migration: { tag: string }) => migration.tag)).toEqual([
      'v1-mobile-hub', 'v2-restore-hub', 'v3-number-hub', 'v4-agent-quota-hub',
      'v5-demo-hub', 'v6-journal-buffer', 'v7-french-speech', 'v8-remove-french-speech',
      'v9-remove-restore-hub', 'v10-demo-hub-v2',
    ]);
    expect(config.migrations?.find((migration: { tag: string }) => migration.tag === 'v9-remove-restore-hub'))
      .toMatchObject({ deleted_classes: ['RestoreHub'] });
    expect(config.migrations?.at(-1)).toMatchObject({ tag: 'v10-demo-hub-v2', new_sqlite_classes: ['DemoHubV2'] });
    expect(config.triggers.crons).toContain('* * * * *');
    const workerSource = readFileSync('worker/index.ts', 'utf8');
    expect(workerSource).not.toContain("export { RestoreHub }");
    for (const className of ['MobileHub', 'NumberHub', 'AgentQuotaHub', 'DemoHub', 'JournalBuffer']) {
      expect(workerSource).toContain(`export { ${className} } from './durable/${className}'`);
    }
    expect(workerSource).toContain("export { DemoHub as DemoHubV2 } from './durable/DemoHub'");
    expect(readFileSync('services/rivet-actors/actors.js', 'utf8')).toContain('restoreCoordinator');
  });

  it('omits intentionally-empty optional vars to stay under the Workers Free var limit', () => {
    const result = ts.parseConfigFileTextToJson('wrangler.jsonc', readFileSync('wrangler.jsonc', 'utf8'));
    expect(result.error).toBeUndefined();
    const vars = result.config.vars;
    expect(vars).not.toHaveProperty('APPLE_WEBCREDENTIALS_APP_IDS');
    expect(vars).not.toHaveProperty('WEBAUTHN_ANDROID_CERT_SHA1');
    expect(Object.keys(vars)).toHaveLength(34);
  });

  it('prevents previews from using production D1, KV, R2, or Email bindings', () => {
    const result = ts.parseConfigFileTextToJson('wrangler.jsonc', readFileSync('wrangler.jsonc', 'utf8'));
    expect(result.error).toBeUndefined();
    const config = result.config;
    expect(config.preview_urls).toBe(false);
    expect(config.previews).toBeDefined();
    expect(config.previews.vars?.DESKTOP_NATIVE_V3_ENABLED).toBe('false');
    const previewsJson = JSON.stringify(config.previews);
    expect(previewsJson).not.toContain('aba10fd7-bb8b-432c-a5ec-1701e43654c6');
    expect(previewsJson).not.toContain('33a5cd31362243138590c446614ffb9b');
    expect(previewsJson).not.toContain('"company-stock-images"');
    expect(previewsJson).not.toContain('admin@afmarbre.com');
    expect(config.previews.kv_namespaces).toBeUndefined();
    expect(config.previews.d1_databases).toBeUndefined();
    expect(config.previews.r2_buckets).toBeUndefined();
    expect(config.previews.send_email).toBeUndefined();
  });
});
