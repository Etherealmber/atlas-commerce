import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { shadowPhase3Probes } from '../lib/rustShadowDiagnostics';

const required = process.env.ATLAS_REQUIRE_WASM === '1';
const directory = 'worker/wasm';
const files = ['atlas_inventory', 'atlas_backup', 'atlas_auth'];
describe('Phase 3 compiled Rust synthetic contract probes', () => {
  it.skipIf(!required && !files.every(name => existsSync(`${directory}/${name}.wasm`)))('executes each compiled candidate against the TypeScript shadow reference', async () => {
    const instances: WebAssembly.Instance[] = [];
    for (const name of files) {
      const path = `${directory}/${name}.wasm`;
      expect(existsSync(path), `${name} WASM required`).toBe(true);
      const mod = await WebAssembly.compile(new Uint8Array(readFileSync(path)));
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      instances.push(new WebAssembly.Instance(mod, {}));
    }
    const [inventory, backup, auth] = instances.map(instance => instance.exports);
    const inv = () => Number((inventory.inventory_status as Function)(10, 3, 0, 0, 2.5, 0) === 0 && (inventory.inventory_quantity as Function)(10, 3, 0, 0, 2.5, 0) === 12.5)
      | (Number((inventory.inventory_status as Function)(1, 3, 0, 1, 2, 0) === 2) << 1)
      | (Number((inventory.inventory_status as Function)(4, 9, 0, 2, 5, 8) === 3) << 2);
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      shadowPhase3Probes({ RUST_SHADOW_ENABLED: 'true', RUST_SHADOW_SAMPLE_RATE: '1' }, {
        'atlas-inventory': inv, 'atlas-backup': () => Number((backup.backup_shadow_probe_v1 as Function)()), 'atlas-auth': () => Number((auth.auth_shadow_probe_v1 as Function)()),
      });
      expect(log.mock.calls.map(call => (call[1] as any).code)).toEqual(['MATCH', 'MATCH', 'MATCH']);
      log.mockClear();
      shadowPhase3Probes({ RUST_SHADOW_ENABLED: 'true', RUST_SHADOW_SAMPLE_RATE: '1' });
      expect(log.mock.calls.map(call => (call[1] as any).code)).toEqual(['MATCH', 'MATCH', 'MATCH']);
    } finally { log.mockRestore(); }
  });
});
