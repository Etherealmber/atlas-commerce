import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { shadowPhase3Probes, shadowAuthTime, shadowBackupDigest, shadowBackupRestoreOrder, shadowBackupCompatibility, shadowSessionPolicy, shadowDpopJti, shadowRestoreRow, shadowRestoreSelection, shadowQrExchangeBranch, shadowDpopField, shadowSessionBindings, shadowRestoreSize, shadowChallengeRequest, shadowBackupEvidenceShape, shadowDpopHeader, shadowStagedSurrogates, shadowStagedLimit, shadowQrCreateInput, shadowAbsentTableSentinel, shadowQrTerminal, shadowRestoreTableFilter, shadowQrStatusEligibility, shadowBackupEnvelope, shadowDpopClaimKeys, shadowQrPredicates, shadowScrubAction, shadowStrictJsonBudget } from '../lib/rustShadowDiagnostics';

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
    const parser = (text: string) => {
      const memory = auth.memory as WebAssembly.Memory;
      const ptr = Number((auth.auth_json_alloc_v1 as Function)(text.length));
      try {
        const units = new Uint16Array(memory.buffer, ptr, text.length);
        for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i);
        return Number((auth.auth_json_validate_v1 as Function)(ptr, text.length));
      } finally { (auth.auth_json_free_v1 as Function)(ptr, text.length); }
    };
    for (const text of ['{}', '[true,false,null,-1.2e+3]', '{"a":{"b":2}}', '{"𝄞":1}']) expect(parser(text), text).toBe(1);
    for (const text of ['', '[1,]', '01', '1.', '{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"x":{"y":1,"y":2}}', '"\\q"', `[${Array(100).fill('0').join(',')}]`, '[[[[[[[[[0]]]]]]]]]']) expect(parser(text), text).toBe(0);
    // This is the strict auth diagnostic parser, not the Worker JSON parser:
    // duplicate keys intentionally differ, and canonicalization is host-side.
    expect(parser('{"k":1,"k":2}')).toBe(0);
    expect(JSON.parse('{"k":1,"k":2}')).toEqual({ k: 2 });
    for (const text of ['{"n":9007199254740993,"d":1.2345678901234567e-99}', '{"\\u0000":"é😀","10":1,"2":2}', '[0,-0,1e+21,5e-324]']) {
      expect(parser(text)).toBe(1);
      expect(() => JSON.parse(text)).not.toThrow();
    }
    // Raw JSON is parsed and reserialized in Rust, then independently hashed.
    // Worker JSON.parse/JSON.stringify and Node's SHA-256 are the reference.
    const verifyDigest = (raw: string, hash: string) => {
      const mem = backup.memory as WebAssembly.Memory;
      const alloc = backup.backup_scrub_alloc_v1 as Function, free = backup.backup_scrub_free_v1 as Function;
      const ptr = Number(alloc(raw.length)), hp = Number(alloc(hash.length));
      try {
        const data = new Uint16Array(mem.buffer, ptr, raw.length), digest = new Uint16Array(mem.buffer, hp, hash.length);
        for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
        for (let i = 0; i < hash.length; i++) digest[i] = hash.charCodeAt(i);
        return Number((backup.backup_canonical_digest_verify_v1 as Function)(ptr, raw.length, hp, hash.length));
      } finally { free(ptr, raw.length); free(hp, hash.length); }
    };
    for (const raw of [
      '[]', '{"z":0,"10":1,"2":2,"01":3,"z":4}',
      '["é😀","\\ud800","\\n",1.2300e-7,-0,1e21,0.000001]',
      '{"n":9007199254740993,"d":1.2345678901234567e-99}',
      '[5e-324,1e-7,1e20,1e21]', JSON.stringify({ long: 'é😀'.repeat(500) }),
    ]) {
      const canonical = JSON.stringify(JSON.parse(raw));
      const hash = createHash('sha256').update(canonical).digest('hex');
      expect(verifyDigest(raw, hash), raw).toBe(1);
      expect(verifyDigest(raw, '0'.repeat(64)), raw).toBe(0);
      expect(verifyDigest(raw, hash.toUpperCase()), raw).toBe(0);
    }
    // Binary64 midpoint parsing (ties-to-even), adjacent values, and shortest
    // JSON rendering. These are not the UI's financial rounding rules.
    const decimals: [string, string][] = [
      ['1.00000000000000011102230246251565404236316680908203125', '1'],
      ['1.00000000000000011102230246251565404236316680908203126', '1.0000000000000002'],
      ['1.00000000000000033306690738754696212708950042724609375', '1.0000000000000004'],
      ['-1.00000000000000011102230246251565404236316680908203125', '-1'],
      ['1.23456789012345625', '1.2345678901234562'],
      ['1.23456789012345675', '1.2345678901234567'],
      ['2.675', '2.675'], ['1.005', '1.005'],
      ['9007199254740993', '9007199254740992'], ['9007199254740995', '9007199254740996'],
      ['1000000000000000128', '1000000000000000100'],
      ['-0.000', '0'], ['1.23000', '1.23'], ['0.0000001', '1e-7'], ['0.0000010', '0.000001'],
      ['2.2250738585072012e-308', '2.2250738585072014e-308'], ['2.4703282292062327e-324', '0'],
    ];
    for (const [raw, expected] of decimals) {
      expect(JSON.stringify(JSON.parse(raw)), raw).toBe(expected);
      const hash = createHash('sha256').update(expected).digest('hex');
      expect(verifyDigest(raw, hash), raw).toBe(1);
    }
    expect(verifyDigest('[1,]', '0'.repeat(64))).toBe(2);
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
      log.mockClear();
      const shadowEnv = { RUST_SHADOW_ENABLED: 'true', RUST_SHADOW_SAMPLE_RATE: '1' };
      shadowAuthTime(shadowEnv, 'dpop_time', 1700000000, 1699999940);
      shadowAuthTime(shadowEnv, 'session_expiry', 1700000000000, 1700000000000);
      shadowBackupDigest(shadowEnv, 'a'.repeat(64), 'a'.repeat(64));
      shadowBackupDigest(shadowEnv, 'a'.repeat(64), 'b'.repeat(64));
      shadowBackupRestoreOrder(shadowEnv, ['child', 'other', 'parent'], ['parent', 'child'], ['parent', 'child', 'other']);
      shadowBackupCompatibility(shadowEnv, { version: 1 }, true);
      shadowSessionPolicy(shadowEnv, 100, 10, 110, 100, true);
      shadowDpopJti(shadowEnv, 'A'.repeat(22), true);
      shadowDpopJti(shadowEnv, 'A'.repeat(21) + 'B', false);
      shadowRestoreRow(shadowEnv, { id: 1 }, new Set(['id']), true);
      shadowRestoreRow(shadowEnv, { id: false }, new Set(['id']), false);
      shadowDpopField(shadowEnv, 0, 'POST', true, 'POST', true, true, true);
      shadowDpopField(shadowEnv, 2, undefined, false, undefined, false, true, true);
      shadowQrExchangeBranch(shadowEnv, { status: 'approved', expires_at: 99, exchange_reserved: true }, 100, 6);
      shadowRestoreSelection(shadowEnv, 'job', ['products'], { products: [] }, new Set(['products']), new Set(), [], [], null);
      shadowSessionBindings(shadowEnv, { revoked: 0, origin: 'origin', username: 'username', role: 'role' }, 'origin', 'username', 'role');
      shadowRestoreSize(shadowEnv, ['products'], { products: [] }, 5000, 8388608, true);
      shadowChallengeRequest(shadowEnv, 'approve', 'system_browser', false, 'proof', false);
      shadowDpopField(shadowEnv, 3, undefined, false, undefined, false, true, true);
      shadowBackupEvidenceShape(shadowEnv, ['t'], { t: 'schema' }, { t: [] }, ['t'], { t: { columns: [], rows: [] } });
      shadowDpopHeader(shadowEnv, { typ: 'dpop+jwt', alg: 'ES256', jwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } });
      shadowStagedSurrogates(shadowEnv, ['\ud800'], false);
      shadowStagedLimit(shadowEnv, 401, 400, false);
      shadowQrCreateInput(shadowEnv, { token: 'a'.repeat(48), username: '', role: '', created_by: 'desktop-v3', request_id: 'id', expires_at: 101 }, 100);
      shadowAbsentTableSentinel(shadowEnv, { error: 'table_missing_or_skip' }, true);
      shadowQrTerminal(shadowEnv, 'denied');
      shadowRestoreTableFilter(shadowEnv, { t: [] }, new Set(['t']), false, new Set(), new Set(), ['t'], []);
      shadowQrStatusEligibility(shadowEnv, 'claimed');
      shadowBackupEnvelope(shadowEnv, new Uint8Array([65,66,75,49,...Array.from({ length: 13 }, () => 0)]), true);
      shadowDpopClaimKeys(shadowEnv, { jti: '', htm: '', htu: '', iat: 1, nonce: '' });
      shadowQrPredicates(shadowEnv, { reserved: 1, expiry: 100, now: 100, status: 'claimed', stored: 'a', incoming: 'b', creator: 'x', username: 'y', role: 'user' });
      shadowScrubAction(shadowEnv, 1, true, false, 2);
      shadowStrictJsonBudget(shadowEnv, 8, 100, true);
      expect(log.mock.calls.map(call => (call[1] as any).code)).toEqual(Array(33).fill('MATCH'));
    } finally { log.mockRestore(); }
  });
});
