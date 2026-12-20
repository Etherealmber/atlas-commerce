import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { buildCargoExamples } from './helpers/cargoExamples';
import { beforeAll, describe, expect, it } from 'vitest';
import { validTypedRestoreRow } from '../lib/typedRestoreSnapshot';

// Native contract drivers exercise the actual Rust functions. They are test
// adapters only, not a WASM ABI or a live Worker authorization/restore path.
const required = process.env.ATLAS_REQUIRE_AUTH_CORE_CONTRACT === '1';
const cargo = spawnSync('cargo', ['--version'], { encoding: 'utf8' });
const hasCargo = cargo.status === 0;
let executables: Record<string, string> = {};
const nonce = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
function driver(name: string, args: string[]) {
  const result = spawnSync(executables[name], args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || `driver exited ${result.status}`);
  return result.stdout.trim();
}

describe.skipIf(!hasCargo && !required)('Rust phase 2 native parity', () => {
  beforeAll(() => {
    if (!hasCargo) throw new Error('cargo is required for phase 2 parity');
    executables = buildCargoExamples(['-p', 'atlas-auth', '-p', 'atlas-backup', '--examples'], ['phase2_auth', 'phase2_backup', 'typed_contract']);
  }, 130000);

  it('matches the candidate session policy at expiry and skew boundaries', () => {
    const rows: [string, string, string, number][] = [
      ['issuer', 'user', 'read', 5], ['issuer', 'user', 'read', 4],
      ['issuer', 'user', 'read', 104], ['issuer', 'user', 'read', 105],
      ['other', 'user', 'read', 50], ['issuer', 'other', 'read', 50], ['issuer', 'user', 'write', 50],
    ];
    for (const [iss, sub, scope, now] of rows) {
      const expected = iss === 'issuer' && sub === 'user' && scope === 'read' && now + 5 >= 10 && now < 105;
      expect(driver('phase2_auth', ['session', iss, sub, scope, String(now)])).toBe(String(expected));
    }
  });

  it('matches DPoP claim checks including replay, nonce, request and ath', () => {
    const jti = Buffer.alloc(16).toString('base64url');
    const tokenDigest = createHash('sha256').update('test-access-token').digest();
    const tokenHex = tokenDigest.toString('hex');
    const ath = tokenDigest.toString('base64url');
    const good = [jti, 'POST', 'https://example.test/x', nonce, '100', '-', 'false', '-'];
    const vectors = [good, [jti, 'GET', good[2], nonce, '100', '-', 'false', '-'],
      [jti, good[1], good[2] + '?x=1', nonce, '100', '-', 'false', '-'],
      [jti, good[1], good[2], 'bad', '100', '-', 'false', '-'],
      [jti, good[1], good[2], nonce, '39', '-', 'false', '-'],
      [jti, good[1], good[2], nonce, '100', '-', 'true', '-'],
      [jti, good[1], good[2], nonce, '100', ath, 'false', tokenHex],
      [jti, good[1], good[2], nonce, '100', '-', 'false', tokenHex],
      [jti.slice(0, -1) + 'B', good[1], good[2], nonce, '100', '-', 'false', '-']];
    for (const [id, method, target, n, issued, a, seen, bound] of vectors) {
      const raw = Buffer.from(id, 'base64url');
      const validId = /^[A-Za-z0-9_-]+$/.test(id) && raw.toString('base64url') === id && raw.length >= 16 && raw.length <= 64;
      const expected = validId && method === 'POST' && target === good[2] && n === nonce && Math.abs(100 - Number(issued)) <= 60 && seen === 'false' && (bound === tokenHex ? a === ath : a === '-');
      expect(driver('phase2_auth', ['dpop', id, method, target, n, issued, a, seen, bound])).toBe(String(expected));
    }
  });

  it('compares a host-SHA256 checked plan and rejects bad manifest inputs', () => {
    const rows = '[]';
    const digest = createHash('sha256').update(rows).digest('hex');
    const parentRows = '[{"id":1}]';
    const parentDigest = createHash('sha256').update(parentRows).digest('hex');
    const vectors = [
      { name: 'child', hash: digest, actual: digest, version: '1', edge: 'normal', ok: true },
      { name: 'child', hash: digest, actual: digest, parentHash: digest, version: '1', edge: 'normal', ok: false },
      { name: 'child', hash: '0'.repeat(64), actual: digest, version: '1', edge: 'normal', ok: false },
      { name: 'child', hash: '', actual: digest, version: '1', edge: 'normal', ok: false },
      { name: '_cf_meta', hash: digest, actual: digest, version: '1', edge: 'normal', ok: false },
      { name: 'unknown', hash: digest, actual: digest, version: '1', edge: 'normal', ok: false },
      { name: 'child', hash: digest, actual: digest, version: '2', edge: 'normal', ok: false },
      { name: 'child', hash: digest, actual: digest, version: '1', edge: 'cycle', ok: false },
      { name: 'child', hash: digest, actual: digest, version: '1', edge: 'missing', ok: false },
    ];
    for (const v of vectors) {
      expect(driver('phase2_backup', [rows, v.name, v.hash, v.actual, v.version, v.edge, parentRows, v.parentHash ?? parentDigest, parentDigest])).toBe(v.ok ? 'parent,child' : 'error');
    }
  });

  it('compares SQLite typed-value encodings with the live Worker validator', () => {
    const cases: [string, string | null][] = [
      ['integer', '9007199254740993'], ['integer', '-'], ['real', '.5'],
      ['real', '1e-3'], ['real', '1e'], ['real', '+1'], ['real', 'NaN'],
      ['text', '610062'], ['blob', '00FF'], ['blob', 'aa'], ['blob', '0'],
      ['null', null], ['null', ''], ['unknown', ''],
      ['integer', ''], ['integer', '-0'], ['integer', '+1'], ['integer', '１２'],
      ['real', '1.'], ['real', '-.5'], ['real', '1E+9'], ['real', '1e-'], ['real', 'Infinity'],
      ['text', ''], ['text', 'F09F9880'], ['text', '0A0'], ['blob', '00ff'],
      ['integer', '9223372036854775807'], ['integer', '-9223372036854775808'], ['integer', '00'],
      ['real', '4.9406564584124654e-324'], ['real', '1.7976931348623157E+308'], ['real', '--1'],
      ['text', 'F09F9880E6BCA2'], ['blob', 'FFFFFFFFFFFFFFFF'], ['blob', 'GG'],
    ];
    for (const [kind, value] of cases) {
      const actual = driver('typed_contract', [kind, value === null ? 'none' : 'some', value ?? '']);
      expect(actual, `${kind} ${value}`).toBe(String(validTypedRestoreRow([[kind, value]], 1)));
    }
  });
  it('compares access-token input shape and ath encoding using host SHA-256', () => {
    for (const token of ['token-123', '', 'bad token', 'é', 'x'.repeat(4097)]) {
      const digest = createHash('sha256').update(token).digest();
      const ath = digest.toString('base64url');
      const expected = /^[\x21-\x7e]{1,4096}$/.test(token);
      expect(driver('phase2_auth', ['ath', token, ath, digest.toString('hex')])).toBe(String(expected));
      expect(driver('phase2_auth', ['ath', token, 'wrong', digest.toString('hex')])).toBe('false');
    }
  });

});
