#!/usr/bin/env node
/**
 * Build the zero-import Upstash REST protocol core for the Worker and verify
 * its C ABI and command/result contracts before bundling it into Cloudflare.
 * The Worker still uses platform `fetch` for HTTPS; all Redis wire commands,
 * response validation, and upstream failure classification are implemented in Rust.
 */
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureRustWasmToolchain, isAutomatedBuildEnv } from './ensure-rust-wasm-toolchain.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const crateDir = resolve(rootDir, 'rust/atlas-upstash-core');
const manifestPath = resolve(crateDir, 'Cargo.toml');
const targetWasm = resolve(crateDir, 'target/wasm32-unknown-unknown/release/atlas_upstash_core.wasm');
const outWasm = resolve(rootDir, 'worker/wasm/atlas_upstash_core.wasm');
const cacheStampPath = resolve(rootDir, 'worker/wasm/.upstash-wasm-build.json');
const ABI_VERSION = 1;
const REQUIRED_EXPORTS = ['memory', 'ur_abi_version', 'ur_alloc', 'ur_dealloc', 'ur_build_command', 'ur_validate_response'];
const OP = { ping: 1, get: 2, set: 3, bump: 4 };

const strict = process.argv.includes('--strict');
const checkOnly = process.argv.includes('--check-only');
const forceRebuild = process.argv.includes('--force') || process.env.ATLAS_FORCE_UPSTASH_WASM_REBUILD === '1';

function collectRustInputs(dir) {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const files = [];
  for (const entry of entries) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectRustInputs(full));
    else if (entry.isFile() && entry.name.endsWith('.rs')) files.push(full);
  }
  return files;
}

function computeBuildFingerprint(rustcVer) {
  const hash = createHash('sha256');
  const trackedFiles = [
    resolve(rootDir, 'rust-toolchain.toml'),
    manifestPath,
    ...(existsSync(resolve(crateDir, 'Cargo.lock')) ? [resolve(crateDir, 'Cargo.lock')] : []),
    resolve(rootDir, 'scripts/build-upstash-wasm.mjs'),
    ...collectRustInputs(resolve(crateDir, 'src')),
  ];
  hash.update(`rustc:${rustcVer}\n`);
  for (const file of trackedFiles) {
    hash.update(`file:${file.replace(rootDir, '')}\n`);
    hash.update(readFileSync(file));
    hash.update('\n');
  }
  return hash.digest('hex');
}

export async function verifyUpstashWasmBinary(wasmPath) {
  const bytes = readFileSync(wasmPath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const module = await WebAssembly.compile(bytes);
  const imports = WebAssembly.Module.imports(module);
  if (imports.length) throw new Error(`Unexpected Rust Upstash WASM imports: ${imports.map((i) => `${i.module}.${i.name}`).join(', ')}`);
  const exports = WebAssembly.Module.exports(module);
  const missing = REQUIRED_EXPORTS.filter((name) => !exports.some((entry) => entry.name === name));
  if (missing.length) throw new Error(`Rust Upstash WASM exports missing: ${missing.join(', ')}`);

  const instance = await WebAssembly.instantiate(module, {});
  const wasm = instance.exports;
  if (!(wasm.memory instanceof WebAssembly.Memory)) throw new Error('Rust Upstash WASM memory export is missing');
  if (Number(wasm.ur_abi_version()) !== ABI_VERSION) throw new Error(`Unexpected Rust Upstash WASM ABI (expected ${ABI_VERSION})`);

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const allocInput = (input) => {
    if (!input.length) return 0;
    const ptr = Number(wasm.ur_alloc(input.length));
    if (!ptr) throw new Error('Rust Upstash WASM input allocation failed');
    new Uint8Array(wasm.memory.buffer, ptr, input.length).set(input);
    return ptr;
  };
  const build = (op, key = '', value = '', ttl = 0, minimum = 0) => {
    const keyBytes = encoder.encode(key);
    const valueBytes = encoder.encode(value);
    const capacity = 6 * (keyBytes.length + valueBytes.length) + 1024;
    const keyPtr = allocInput(keyBytes);
    const valuePtr = allocInput(valueBytes);
    const outputPtr = Number(wasm.ur_alloc(capacity));
    if (!outputPtr) throw new Error('Rust Upstash WASM output allocation failed');
    try {
      const length = Number(wasm.ur_build_command(op, keyPtr, keyBytes.length, valuePtr, valueBytes.length, ttl, minimum, outputPtr, capacity));
      if (length <= 0 || length > capacity) throw new Error(`Rust Upstash command builder failed (${length})`);
      return decoder.decode(new Uint8Array(wasm.memory.buffer, outputPtr, length));
    } finally {
      if (keyPtr) wasm.ur_dealloc(keyPtr, keyBytes.length);
      if (valuePtr) wasm.ur_dealloc(valuePtr, valueBytes.length);
      wasm.ur_dealloc(outputPtr, capacity);
    }
  };
  const validate = (op, status, object, hasResult, hasError, kind, value = '') => {
    const valueBytes = encoder.encode(value);
    const ptr = allocInput(valueBytes);
    try {
      return Number(wasm.ur_validate_response(op, status, Number(object), Number(hasResult), Number(hasError), kind, ptr, valueBytes.length));
    } finally {
      if (ptr) wasm.ur_dealloc(ptr, valueBytes.length);
    }
  };

  if (build(OP.ping) !== '["PING"]') throw new Error('Rust Upstash PING command smoke test failed');
  if (build(OP.get, 'scope|key') !== '["GET","scope|key"]') throw new Error('Rust Upstash GET command smoke test failed');
  if (build(OP.set, 'k"\\', 'line\n\u0001🙂', 60) !== '["SET","k\\"\\\\","line\\n\\u0001🙂","EX",60]') {
    throw new Error('Rust Upstash SET JSON escaping smoke test failed');
  }
  if (!build(OP.bump, 'scope|cache:gen', '', 0, 41).startsWith('["EVAL","local current = tonumber(redis.call')) {
    throw new Error('Rust Upstash EVAL command smoke test failed');
  }
  for (const [args, expected] of [
    [[OP.ping, 200, true, true, false, 1, 'PONG'], 0],
    [[OP.get, 200, true, true, false, 0, ''], 0],
    [[OP.set, 200, true, true, false, 1, 'OK'], 0],
    [[OP.bump, 200, true, true, false, 2, '42'], 0],
    [[OP.get, 401, false, false, false, 3, ''], 1],
    [[OP.get, 302, false, false, false, 3, ''], 2],
    [[OP.get, 503, false, false, false, 3, ''], 3],
    [[OP.get, 200, true, true, true, 1, ''], 4],
    [[OP.get, 200, true, false, true, 3, ''], 4],
    [[OP.ping, 200, true, true, false, 1, 'wrong'], 5],
  ]) {
    if (validate(...args) !== expected) throw new Error('Rust Upstash response validation smoke test failed');
  }

  return { sha256, abi: ABI_VERSION, sizeKiB: (statSync(wasmPath).size / 1024).toFixed(2) };
}

async function main() {
  if (checkOnly) {
    if (!existsSync(outWasm)) throw new Error(`Rust Upstash WASM artifact missing at ${outWasm}`);
    const info = await verifyUpstashWasmBinary(outWasm);
    console.log(`[upstash-wasm] Verified ${outWasm} (${info.sizeKiB} KiB, sha256=${info.sha256.slice(0, 16)}…, ABI v${info.abi}, 0 imports).`);
    return;
  }

  let toolchain;
  try {
    toolchain = await ensureRustWasmToolchain({
      autoInstall: process.argv.includes('--install') || isAutomatedBuildEnv(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (strict) throw new Error(`Rust Upstash toolchain unavailable: ${message}`);
    if (existsSync(outWasm)) {
      try {
        const info = await verifyUpstashWasmBinary(outWasm);
        console.log(`[upstash-wasm] Verified existing artifact (${info.sizeKiB} KiB, ABI v${info.abi}).`);
        return;
      } catch {
        rmSync(outWasm, { force: true });
        rmSync(cacheStampPath, { force: true });
        console.warn('[upstash-wasm] WARN: Existing artifact failed verification; continuing with the TypeScript/JSON fallback.');
        return;
      }
    }
    console.warn(`[upstash-wasm] WARN: ${message} Continuing with the TypeScript/JSON fallback.`);
    return;
  }

  const fingerprint = computeBuildFingerprint(toolchain.rustcVer);
  if (!forceRebuild && existsSync(outWasm) && existsSync(cacheStampPath)) {
    try {
      const stamp = JSON.parse(readFileSync(cacheStampPath, 'utf8'));
      const actualSha = createHash('sha256').update(readFileSync(outWasm)).digest('hex');
      if (stamp.fingerprint === fingerprint && stamp.wasmSha256 === actualSha) {
        const info = await verifyUpstashWasmBinary(outWasm);
        console.log(`[upstash-wasm] Cache hit — verified ${outWasm} (${info.sizeKiB} KiB, ABI v${info.abi}).`);
        return;
      }
    } catch {
      // Rebuild on a corrupt stamp or binary.
    }
  }

  rmSync(outWasm, { force: true });
  rmSync(cacheStampPath, { force: true });
  try {
    console.log('[upstash-wasm] Running Rust unit tests...');
    execSync(`cargo test --manifest-path "${manifestPath}"`, { stdio: 'inherit', cwd: rootDir });
    console.log('[upstash-wasm] Building wasm32-unknown-unknown --release...');
    execSync(`cargo build --manifest-path "${manifestPath}" --target wasm32-unknown-unknown --release`, { stdio: 'inherit', cwd: rootDir });
    if (!existsSync(targetWasm)) throw new Error(`Rust Upstash WASM build did not produce ${targetWasm}`);
  } catch (error) {
    rmSync(outWasm, { force: true });
    rmSync(cacheStampPath, { force: true });
    if (strict) throw error;
    console.warn('[upstash-wasm] WARN: Rust build failed; continuing with the TypeScript/JSON fallback.');
    return;
  }

  mkdirSync(dirname(outWasm), { recursive: true });
  copyFileSync(targetWasm, outWasm);
  let info;
  try {
    info = await verifyUpstashWasmBinary(outWasm);
  } catch (error) {
    rmSync(outWasm, { force: true });
    rmSync(cacheStampPath, { force: true });
    if (strict) throw error;
    console.warn('[upstash-wasm] WARN: Built artifact failed verification; continuing with the TypeScript/JSON fallback.');
    return;
  }
  writeFileSync(cacheStampPath, JSON.stringify({
    fingerprint,
    rustcVersion: toolchain.rustcVer,
    wasmSha256: info.sha256,
    abiVersion: info.abi,
    builtAt: new Date().toISOString(),
  }, null, 2));
  console.log(`[upstash-wasm] Built & verified ${outWasm} (${info.sizeKiB} KiB, ABI v${info.abi}, 0 imports).`);
}

const isDirect = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  main().catch((error) => {
    console.error('[upstash-wasm] ERROR:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
