import { readFileSync } from 'node:fs';
import { build, type Plugin } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { expect, it } from 'vitest';
import { decryptBackupBytes } from '../routes/backups';

// Strictly opt-in: this test requires the real CI-built Rust module. The
// runner has disposable in-memory bindings and an outbound network deny rule.
// The guard setting is deliberately absent: this exercises its enabled default.
it.skipIf(process.env.ATLAS_ISOLATED_CANARY !== '1')('runs the guarded Worker against isolated D1/R2', async () => {
  const wasm = readFileSync('worker/wasm/atlas_backup.wasm');
  const plugin: Plugin = { name: 'canary-wasm-glob', setup(builder) {
    // Image encoding is outside this canary; fail if unexpectedly invoked.
    builder.onResolve({ filter: /^@cf-wasm\/photon$/ }, () => ({ path: 'unused-photon', namespace: 'canary-photon' }));
    builder.onLoad({ filter: /.*/, namespace: 'canary-photon' }, () => ({ contents: "export class PhotonImage {} export const SamplingFilter = {}; export function resize() { throw Error('CANARY_UNUSED_IMAGE_CODEC'); }", loader: 'js' }));
    builder.onResolve({ filter: /^\.\/product-image-codec$/ }, () => ({ path: 'unused-codec', namespace: 'canary-stub' }));
    builder.onLoad({ filter: /.*/, namespace: 'canary-stub' }, () => ({ contents: "export const PRODUCT_IMAGE_MAX_BYTES = 4194304; export function normalizeProductImage() { throw Error('CANARY_UNUSED_IMAGE_CODEC'); }", loader: 'js' }));
    builder.onLoad({ filter: /rustShadowDiagnostics\.ts$/ }, args => {
      const file = readFileSync(args.path, 'utf8');
      const glob = /import\.meta\.glob\('\.\.\/wasm\/([^']+)', \{ eager: true, import: 'default' \}\)/g;
      let backup = 0;
      const replaced = file.replace(glob, (_all, name: string) => {
        if (name === 'atlas_backup.wasm') { backup++; return "({ 'atlas_backup': __canaryBackupWasm })"; }
        return '({})';
      });
      if (backup !== 1) throw new Error('CANARY_WASM_GLOB_MISSING');
      return { contents: "import __canaryBackupWasm from './canary-backup.wasm';\n" + replaced, loader: 'ts' };
    });
  } };
  const bundle = await build({ entryPoints: ['worker/__tests__/fixtures/restore-canary-worker.ts'], bundle: true, platform: 'browser', format: 'esm', conditions: ['workerd', 'worker', 'browser'], external: ['node:*', './canary-backup.wasm'], loader: { '.wasm': 'binary' }, plugins: [plugin], write: false, logLevel: 'silent' });
  let outbound = 0;
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [{ type: 'ESModule', path: 'canary.mjs', contents: bundle.outputFiles[0].text }, { type: 'CompiledWasm', path: 'canary-backup.wasm', contents: wasm }],
    compatibilityDate: '2026-01-01', compatibilityFlags: ['nodejs_compat'], outboundService: async () => { outbound++; return new Response('denied', { status: 403 }); },
    d1Databases: ['DB'], r2Buckets: ['IMAGES'], bindings: { BACKUP_ENCRYPTION_KEY: 'isolated-synthetic-test-key', RIVET_TOKEN: 'synthetic-test-only' },
  }));
  try {
    const db = await mf.getD1Database('DB'), r2 = await mf.getR2Bucket('IMAGES');
    for (const name of ['0025_backup_run_history.sql', '0026_backup_run_diagnostic_fields.sql']) {
      const sql = readFileSync(`migrations/${name}`, 'utf8').split('\n').filter(line => !line.trimStart().startsWith('--')).join('\n');
      for (const statement of sql.split(';').map(part => part.trim()).filter(Boolean)) await db.prepare(statement).run();
    }
    await db.exec('CREATE TABLE clients(id INTEGER PRIMARY KEY, name TEXT NOT NULL);\nCREATE TABLE app_users(id INTEGER PRIMARY KEY, username TEXT);\nCREATE TABLE invoices(id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients(id));\nINSERT INTO clients VALUES (1, "before");\nINSERT INTO invoices VALUES (1, 1);\nINSERT INTO app_users VALUES (1, "security-stays");');
    const fetch = (path: string, init?: RequestInit) => mf.dispatchFetch(`https://local.test${path}`, init as any);
    const counters = async () => await (await fetch('/test/canary-counters')).json() as { MATCH: number; MISMATCH: number; FALLBACK: number };
    const safety = await (await fetch('/test/safety')).json() as { key: string; sha256: string };
    const bytes = await (await r2.get(safety.key))!.arrayBuffer();
    const preimage = await decryptBackupBytes({ BACKUP_ENCRYPTION_KEY: 'isolated-synthetic-test-key' }, bytes);
    expect(preimage.tables.clients).toEqual([{ id: 1, name: 'before' }]);
    expect(await counters()).toEqual({ MATCH: 1, MISMATCH: 0, FALLBACK: 0 });
    expect(outbound).toBe(0);
    console.log('CANARY_STEP_1_PASS');
    const start = async (id: string, tables: unknown, mode: 'atomic' | 'staged', evidence?: typeof safety, order = ['clients']) => {
      const key = `backups/restore-work/${id}.json`;
      await r2.put(key, JSON.stringify({ tables }));
      const response = await fetch('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, status: 'running', start: true, work_key: key, table_order: order, table_index: 0, restore_mode: mode, ...(evidence ? { safety_key: evidence.key, safety_sha256: evidence.sha256 } : {}) }) });
      expect(response.status).toBe(200);
      return (await response.json() as any).data;
    };
    const invalid = { clients: [{ id: 2, name: 'invalid' }], invoices: [{ id: 1, client_id: 999 }] };
    expect(await start('atomic-rollback', invalid, 'atomic', safety, ['clients', 'invoices'])).toMatchObject({ status: 'failed', error: 'RESTORE_BATCH_FAILED' });
    expect(await db.prepare('SELECT name FROM clients').first()).toEqual({ name: 'before' });
    expect(await db.prepare('SELECT client_id FROM invoices').first()).toEqual({ client_id: 1 });
    const replacement = { clients: [{ id: 1, name: 'restored' }], invoices: [{ id: 1, client_id: 1 }] };
    expect(await start('bounded', replacement, 'atomic', safety, ['clients', 'invoices'])).toMatchObject({ status: 'ok' });
    expect(await db.prepare('SELECT name FROM clients').first()).toEqual({ name: 'restored' });
    expect(await db.prepare('SELECT username FROM app_users').first()).toEqual({ username: 'security-stays' });
    const big = Array.from({ length: 5001 }, (_, id) => ({ id: id + 1, name: `staged-${id}` }));
    const staged = await start('over-bounded', { clients: big }, 'staged');
    expect(staged).toMatchObject({ status: 'ok', restore_mode: 'staged', safety_exported: true, rows: 5001 });
    expect(await db.prepare('SELECT count(*) AS n FROM clients').first()).toEqual({ n: 5001 });
    const exported = await decryptBackupBytes({ BACKUP_ENCRYPTION_KEY: 'isolated-synthetic-test-key' }, await (await r2.get(staged.safety_key))!.arrayBuffer());
    expect(exported.tables.clients).toEqual([{ id: 1, name: 'restored' }]);
    expect(await db.prepare('SELECT username FROM app_users').first()).toEqual({ username: 'security-stays' });
    console.log('CANARY_STEP_2_PASS');
    await db.prepare('DELETE FROM clients WHERE id > 1').run();
    const scheduled = await (await fetch('/test/canary-scheduled', { method: 'POST' })).json() as any;
    expect(scheduled.status).toBe('ok');
    expect(scheduled.result?.success).toBe(true);
    expect([true, false]).toContain(scheduled.result?.skipped);
    if (scheduled.result.skipped) expect(['unchanged', 'cooldown']).toContain(scheduled.result.skip_reason);
    else expect(scheduled.result.snapshot_written).toBe(true);
    const history = await db.prepare("SELECT source, outcome FROM backup_run_history ORDER BY id DESC LIMIT 1").first() as any;
    expect(history.source).toBe('scheduled');
    expect(['created', 'unchanged', 'cooldown']).toContain(history.outcome);
    console.log('CANARY_STEP_3_PASS');
    // Products use the actual route/cache against the same disposable D1.
    await db.exec(`CREATE TABLE products(id INTEGER PRIMARY KEY, sku TEXT, name TEXT, barcode TEXT, category TEXT, unit TEXT, price REAL, stock_quantity REAL, low_stock_threshold REAL, parent_id INTEGER, variant_label TEXT, is_active INTEGER, track_inventory INTEGER);\nINSERT INTO products VALUES(1,'sku','old',NULL,NULL,'u',42,3,1,NULL,NULL,1,1);`);
    const product = async (role: string) => (await (await fetch('/api/products?fields=mobile', { headers: { Authorization: role } })).json()) as any;
    const ownerBefore = await product('owner'), stockBefore = await product('stock');
    expect(ownerBefore.data[0]).toMatchObject({ name: 'old', price: 42 });
    expect(stockBefore.data[0]).not.toHaveProperty('price');
    expect(stockBefore.meta.cache).toBe('hit');
    const generationBefore = (await (await fetch('/test/canary-generation')).json() as any).generation;
    const productSafety = await (await fetch('/test/safety')).json() as typeof safety;
    const productRows = [{ id: 1, sku: 'sku', name: 'new', barcode: null, category: null, unit: 'u', price: 73, stock_quantity: 3, low_stock_threshold: 1, parent_id: null, variant_label: null, is_active: 1, track_inventory: 1 }];
    expect(await start('product-restore', { products: productRows }, 'atomic', productSafety, ['products'])).toMatchObject({ status: 'ok' });
    const generationAfter = (await (await fetch('/test/canary-generation')).json() as any).generation;
    expect(generationAfter).toBeGreaterThan(generationBefore);
    expect((await product('owner')).data[0]).toMatchObject({ name: 'new', price: 73 });
    const stockAfter = await product('stock');
    expect(stockAfter.data[0]).toMatchObject({ name: 'new' });
    expect(stockAfter.data[0]).not.toHaveProperty('price');
    expect(await db.prepare('SELECT username FROM app_users').first()).toEqual({ username: 'security-stays' });
    expect(await counters()).toEqual({ MATCH: 2, MISMATCH: 0, FALLBACK: 0 });
    expect(outbound).toBe(0);
    console.log('CANARY_STEP_4_CACHE_PASS');
  } finally { await mf.dispose(); }
}, 120000);
