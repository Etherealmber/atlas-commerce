#!/usr/bin/env node
/**
 * Verifies the actual production Worker + Client build output under `dist/`
 * after `vite build`:
 *   1. `dist/company_stock/wrangler.json` and `dist/company_stock/index.js` exist
 *   2. `dist/client/index.html` exists
 *   3. Finance WASM is required; Upstash Rust WASM is bundled and verified when present.
 *      If the optional Upstash artifact is absent, the TypeScript/JSON protocol is used.
 *   4. Each bundled `.wasm` asset matches its source byte-for-byte and passes
 *      its C ABI, zero-import, command/result, and finance memory-safety checks.
 *
 * Never substitutes a fake binary; finance WASM remains required, and CI can require Upstash WASM with ATLAS_REQUIRE_WASM=1.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyWasmBinary } from './build-finance-wasm.mjs';
import { verifyUpstashWasmBinary } from './build-upstash-wasm.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const sourceWasm = resolve(rootDir, 'worker/wasm/atlas_finance_core.wasm');
const sourceUpstashWasm = resolve(rootDir, 'worker/wasm/atlas_upstash_core.wasm');
const workerWrangler = resolve(rootDir, 'dist/company_stock/wrangler.json');
const workerEntry = resolve(rootDir, 'dist/company_stock/index.js');
const workerAssetsDir = resolve(rootDir, 'dist/company_stock/assets');
const clientIndex = resolve(rootDir, 'dist/client/index.html');

async function main() {
  for (const [label, path] of [
    ['Worker Wrangler manifest', workerWrangler],
    ['Worker bundle entry', workerEntry],
    ['Client index.html', clientIndex],
    ['Source finance WASM binary', sourceWasm],
  ]) {
    if (!existsSync(path)) {
      throw new Error(`${label} missing at ${path}`);
    }
  }

  if (!existsSync(workerAssetsDir)) {
    throw new Error(`Worker assets directory missing at ${workerAssetsDir}`);
  }

  const assets = readdirSync(workerAssetsDir);
  const bundledFiles = assets.filter((name) => name.includes('atlas_finance_core') && name.endsWith('.wasm'));
  if (bundledFiles.length === 0) {
    throw new Error(
      `Compiled finance WASM binary was NOT bundled into ${workerAssetsDir}. ` +
        `Check worker/lib/financeCore.ts import.meta.glob and vite.config.ts.`,
    );
  }

  const workerManifest = JSON.parse(readFileSync(workerWrangler, 'utf8'));
  if (workerManifest.main !== 'index.js') {
    throw new Error(`Expected ${workerWrangler} "main" to be "index.js", got "${workerManifest.main}".`);
  }
  const workerBundleSource = readFileSync(workerEntry, 'utf8');

  const expectedSha = createHash('sha256').update(readFileSync(sourceWasm)).digest('hex');
  for (const file of bundledFiles) {
    const bundledPath = resolve(workerAssetsDir, file);
    const info = await verifyWasmBinary(bundledPath);
    if (info.sha256 !== expectedSha) {
      throw new Error(
        `Bundled WASM ${bundledPath} sha256 (${info.sha256}) differs from ${sourceWasm} (${expectedSha}).`,
      );
    }
    if (!workerBundleSource.includes(file)) {
      throw new Error(
        `Bundled WASM asset ${file} is not referenced in ${workerEntry}.`,
      );
    }
    console.log(
      `[verify-bundle] Production bundle OK: dist/company_stock/assets/${file} (${info.sizeKiB} KiB, sha256=${info.sha256.slice(0, 16)}…, ABI v${info.abi}).`,
    );
  }

  const bundledUpstashFiles = assets.filter((name) => name.includes('atlas_upstash_core') && name.endsWith('.wasm'));
  const requireWasm = process.env.ATLAS_REQUIRE_WASM === '1' || process.argv.includes('--require-upstash-wasm');
  if (!existsSync(sourceUpstashWasm)) {
    if (requireWasm) throw new Error(`Required Upstash Rust WASM binary missing at ${sourceUpstashWasm}.`);
    if (bundledUpstashFiles.length) throw new Error(`Upstash WASM assets were emitted without a source artifact at ${sourceUpstashWasm}.`);
    console.log('[verify-bundle] Upstash WASM is absent; the TypeScript/JSON protocol fallback is active.');
    return;
  }
  if (bundledUpstashFiles.length === 0) {
    throw new Error(`Compiled Upstash Rust WASM binary was NOT bundled into ${workerAssetsDir}. Check worker/lib/upstashRustWasm.ts and vite.config.ts.`);
  }
  const expectedUpstashSha = createHash('sha256').update(readFileSync(sourceUpstashWasm)).digest('hex');
  for (const file of bundledUpstashFiles) {
    const bundledPath = resolve(workerAssetsDir, file);
    const info = await verifyUpstashWasmBinary(bundledPath);
    if (info.sha256 !== expectedUpstashSha) {
      throw new Error(`Bundled Upstash WASM ${bundledPath} sha256 (${info.sha256}) differs from ${sourceUpstashWasm} (${expectedUpstashSha}).`);
    }
    if (!workerBundleSource.includes(file)) throw new Error(`Bundled Upstash WASM asset ${file} is not referenced in ${workerEntry}.`);
    console.log(`[verify-bundle] Upstash Rust bundle OK: dist/company_stock/assets/${file} (${info.sizeKiB} KiB, sha256=${info.sha256.slice(0, 16)}…, ABI v${info.abi}).`);
  }
}

main().catch((err) => {
  console.error('[verify-bundle] ERROR:', err instanceof Error ? err.message : err);
  process.exit(1);
});
