#!/usr/bin/env node
// Optional isolated diagnostic modules. Never required for live Worker behavior.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { cargoEnvironment, resolveCargo } from './resolve-cargo.mjs';
const root = process.cwd();
const outDir = resolve(root, 'worker/wasm');
const crates = ['atlas_inventory', 'atlas_backup', 'atlas_auth'];
const required = process.argv.includes('--strict');
mkdirSync(outDir, { recursive: true });
for (const name of crates) rmSync(resolve(outDir, `${name}.wasm`), { force: true });
try {
  const cargo = resolveCargo();
  execFileSync(cargo, ['build', '--manifest-path', 'rust/Cargo.toml', '--locked', '--release', '--target', 'wasm32-unknown-unknown', '-p', 'atlas-inventory', '-p', 'atlas-backup', '-p', 'atlas-auth'], { cwd: root, stdio: 'inherit', env: cargoEnvironment(cargo) });
  const target = process.env.CARGO_TARGET_DIR ? resolve(root, process.env.CARGO_TARGET_DIR) : resolve(root, 'rust/target');
  for (const name of crates) {
    const source = resolve(target, 'wasm32-unknown-unknown/release', `${name}.wasm`);
    if (!existsSync(source)) throw new Error(`missing ${name} artifact`);
    const module = await WebAssembly.compile(readFileSync(source));
    if (WebAssembly.Module.imports(module).length) throw new Error(`unexpected ${name} imports`);
    const exports = new WebAssembly.Instance(module, {}).exports;
    if (name === 'atlas_auth' && (typeof exports.auth_json_alloc_v1 !== 'function' || typeof exports.auth_json_validate_v1 !== 'function' || typeof exports.auth_json_free_v1 !== 'function' || !(exports.memory instanceof WebAssembly.Memory))) throw new Error('auth strict JSON ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_qr_reservation_shadow_v1 !== 'function' || exports.auth_qr_reservation_shadow_v1(1,100,30100) !== 1 || typeof exports.auth_qr_device_shadow_v1 !== 'function' || exports.auth_qr_device_shadow_v1(0,1,1,0) !== 1 || typeof exports.auth_qr_review_shadow_v1 !== 'function' || exports.auth_qr_review_shadow_v1(0,1,0) !== 1 || typeof exports.auth_json_budget_shadow_v1 !== 'function' || exports.auth_json_budget_shadow_v1(8,100) !== 1)) throw new Error('auth predicate ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_scrub_alloc_v1 !== 'function' || typeof exports.backup_scrub_run_v1 !== 'function' || typeof exports.backup_scrub_free_v1 !== 'function' || !(exports.memory instanceof WebAssembly.Memory))) throw new Error('backup raw scrub ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_scrub_action_shadow_v1 !== 'function' || exports.backup_scrub_action_shadow_v1(1,1,0) !== 2)) throw new Error('backup scrub ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_dpop_claim_keys_shadow_v1 !== 'function' || exports.auth_dpop_claim_keys_shadow_v1(31,0) !== 1 || exports.auth_dpop_claim_keys_shadow_v1(30,0) !== 0 || typeof exports.auth_qr_status_eligibility_shadow_v1 !== 'function' || exports.auth_qr_status_eligibility_shadow_v1(1,2) !== 0 || exports.auth_qr_status_eligibility_shadow_v1(1,1) !== 2)) throw new Error('auth keys/status ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_envelope_shadow_v1 !== 'function' || exports.backup_envelope_shadow_v1(17,65,66,75,49) !== 1 || exports.backup_envelope_shadow_v1(16,65,66,75,49) !== 0)) throw new Error('backup envelope ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_table_filter_shadow_v1 !== 'function' || exports.backup_table_filter_shadow_v1(1,1,1,1,1) !== 2 || exports.backup_table_filter_shadow_v1(0,1,1,1,1) !== 0)) throw new Error('backup table filter ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_qr_terminal_shadow_v1 !== 'function' || exports.auth_qr_terminal_shadow_v1(1) !== 1 || exports.auth_qr_terminal_shadow_v1(0) !== 0)) throw new Error('QR terminal ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_qr_create_shadow_v1 !== 'function' || exports.auth_qr_create_shadow_v1(1,1,1,1,1,1,2,0,0,1) !== 1 || exports.auth_qr_create_shadow_v1(1,1,1,1,1,1,2,1,0,1) !== 0)) throw new Error('QR create ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_absent_sentinel_shadow_v1 !== 'function' || exports.backup_absent_sentinel_shadow_v1(1,1,1) !== 1 || exports.backup_absent_sentinel_shadow_v1(1,2,1) !== 0)) throw new Error('backup sentinel ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_surrogate_unit_shadow_v1 !== 'function' || exports.backup_surrogate_unit_shadow_v1(0xd800) !== 1 || exports.backup_surrogate_unit_shadow_v1(0xdc00) !== 2 || typeof exports.backup_stage_limit_shadow_v1 !== 'function' || exports.backup_stage_limit_shadow_v1(401,400) !== 0)) throw new Error('backup stage ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_dpop_header_shadow_v1 !== 'function' || exports.auth_dpop_header_shadow_v1(7,0,1,1,1,15,0,1,1) !== 1 || exports.auth_dpop_header_shadow_v1(7,0,1,1,1,15,1,1,1) !== 0)) throw new Error('auth header ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_evidence_shape_shadow_v1 !== 'function' || exports.backup_evidence_shape_shadow_v1(2,2,1,1,1,1,1) !== 0 || exports.backup_evidence_shape_shadow_v1(2,1,1,1,1,1,1) !== 1)) throw new Error('backup evidence shape ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_challenge_request_shadow_v1 !== 'function' || exports.auth_challenge_request_shadow_v1(2,1,0,1,1) !== 0 || exports.auth_challenge_request_shadow_v1(1,1,0,0,0) !== 1)) throw new Error('auth challenge request ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_size_shadow_v1 !== 'function' || exports.backup_size_shadow_v1(5000, 8388608, 5000, 8388608) !== 1 || exports.backup_size_shadow_v1(5001, 0, 5000, 8388608) !== 0)) throw new Error('backup size ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_session_bindings_shadow_v1 !== 'function' || exports.auth_session_bindings_shadow_v1(1,1,1,1) !== 1 || exports.auth_session_bindings_shadow_v1(0,1,1,1) !== 0)) throw new Error('auth session bindings ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_dpop_unit_equal_shadow_v1 !== 'function' || exports.auth_dpop_unit_equal_shadow_v1(65, 65) !== 1 || typeof exports.auth_dpop_method_unit_shadow_v1 !== 'function' || exports.auth_dpop_method_unit_shadow_v1(97) !== 0 || typeof exports.auth_dpop_field_shadow_v1 !== 'function' || exports.auth_dpop_field_shadow_v1(2,0,0,0,0,0,1,1) !== 1)) throw new Error('auth DPoP field ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_qr_exchange_branch_shadow_v1 !== 'function' || exports.auth_qr_exchange_branch_shadow_v1(4, 1, 0) !== 3 || exports.auth_qr_exchange_branch_shadow_v1(4, 1, 1) !== 6)) throw new Error('auth QR branch ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_selection_shadow_v1 !== 'function' || exports.backup_selection_shadow_v1(1,1,1,1,1,1,0,1,0,1) !== 4 || exports.backup_selection_shadow_v1(1,1,1,1,1,1,0,0,0,0) !== 0)) throw new Error('backup selection ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_base64url_value_shadow_v1 !== 'function' || exports.auth_base64url_value_shadow_v1(65) !== 0 || typeof exports.auth_jti_shape_shadow_v1 !== 'function' || exports.auth_jti_shape_shadow_v1(22, 0, 0) !== 1 || exports.auth_jti_shape_shadow_v1(22, 1, 0) !== 0)) throw new Error('auth JTI ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_row_ident_char_shadow_v1 !== 'function' || exports.backup_row_ident_char_shadow_v1(49, 1) !== 0 || typeof exports.backup_row_value_shadow_v1 !== 'function' || exports.backup_row_value_shadow_v1(2, Infinity) !== 0 || typeof exports.backup_row_shape_shadow_v1 !== 'function' || exports.backup_row_shape_shadow_v1(1, 1, 1, 1) !== 1)) throw new Error('backup row ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_session_policy_shadow_v1 !== 'function' || exports.auth_session_policy_shadow_v1(100, 10, 110, 100, 1) !== 1 || exports.auth_session_policy_shadow_v1(100, 10, 111, 100, 1) !== 0)) throw new Error('auth policy ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_compatibility_shadow_v1 !== 'function' || exports.backup_compatibility_shadow_v1(0, 0, 1, 1) !== 1 || exports.backup_compatibility_shadow_v1(0, 0, 1, 0) !== 0)) throw new Error('backup compatibility ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_shadow_probe_v1 !== 'function' || exports.auth_shadow_probe_v1() !== 63)) throw new Error('auth probe ABI mismatch');
    if (name === 'atlas_auth' && (typeof exports.auth_dpop_time_shadow_v1 !== 'function' || exports.auth_dpop_time_shadow_v1(100, 40) !== 1 || exports.auth_dpop_time_shadow_v1(100, 39) !== 0 || typeof exports.auth_expiry_shadow_v1 !== 'function' || exports.auth_expiry_shadow_v1(100, 100) !== 0)) throw new Error('auth time ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_digest_equal_shadow_v1 !== 'function' || exports.backup_digest_equal_shadow_v1(1,2,3,4,5,6,7,8,1,2,3,4,5,6,7,8) !== 1 || exports.backup_digest_equal_shadow_v1(1,2,3,4,5,6,7,8,1,2,3,4,5,6,7,9) !== 0)) throw new Error('backup digest ABI mismatch');
    if (name === 'atlas_backup' && (typeof exports.backup_restore_order_before_v1 !== 'function' || exports.backup_restore_order_before_v1(1, 7, 2, 0) !== 1 || exports.backup_restore_order_before_v1(2, 0, 1, 7) !== 0)) throw new Error('backup order ABI mismatch');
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
