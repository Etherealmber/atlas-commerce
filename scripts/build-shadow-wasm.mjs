#!/usr/bin/env node
// Optional isolated diagnostic modules. Never required for live Worker behavior.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
const root = process.cwd();
const outDir = resolve(root, 'worker/wasm');
const crates = ['atlas_inventory', 'atlas_backup', 'atlas_auth'];
const required = process.argv.includes('--strict');
mkdirSync(outDir, { recursive: true });
for (const name of crates) rmSync(resolve(outDir, `${name}.wasm`), { force: true });
try {
  execFileSync('cargo', ['build', '--manifest-path', 'rust/Cargo.toml', '--locked', '--release', '--target', 'wasm32-unknown-unknown', '-p', 'atlas-inventory', '-p', 'atlas-backup', '-p', 'atlas-auth'], { cwd: root, stdio: 'inherit' });
  const target = process.env.CARGO_TARGET_DIR ? resolve(root, process.env.CARGO_TARGET_DIR) : resolve(root, 'rust/target');
  for (const name of crates) {
    const source = resolve(target, 'wasm32-unknown-unknown/release', `${name}.wasm`);
    if (!existsSync(source)) throw new Error(`missing ${name} artifact`);
    const module = await WebAssembly.compile(readFileSync(source));
    if (WebAssembly.Module.imports(module).length) throw new Error(`unexpected ${name} imports`);
    const exports = new WebAssembly.Instance(module, {}).exports;
    if (name === 'atlas_auth' && (typeof exports.auth_shadow_probe_v1 !== 'function' || exports.auth_shadow_probe_v1() !== 63)) throw new Error('auth probe ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_shadow_probe_v1 !== 'function' || exports.backup_shadow_probe_v1() !== 7)) throw new Error('backup probe ABI mismatch');
    if (name === 'atlas_inventory' && (typeof exports.inventory_abi_version !== 'function' || exports.inventory_abi_version() !== 1 || typeof exports.inventory_status !== 'function' || typeof exports.inventory_quantity !== 'function')) throw new Error('inventory probe ABI mismatch');
    copyFileSync(source, resolve(outDir, `${name}.wasm`));
  }
  console.log('[rust-shadow] built and verified synthetic probe modules');
} catch (error) {
  for (const name of crates) rmSync(resolve(outDir, `${name}.wasm`), { force: true });
  console.warn('[rust-shadow] optional probe modules unavailable:', error instanceof Error ? error.message : 'build failed');
  if (required) process.exitCode = 1;
}
