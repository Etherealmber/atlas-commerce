import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { shadowAuthTime, shadowBackupDigest } from '../lib/rustShadowDiagnostics';

const env = { RUST_SHADOW_ENABLED: 'true', RUST_SHADOW_SAMPLE_RATE: '1' };
describe('live backup digest and auth time shadow subsets', () => {
  it('does nothing when disabled or inputs are not representable', () => {
    const candidate = vi.fn(() => 1);
    shadowAuthTime(undefined, 'dpop_time', 100, 100, candidate);
    shadowAuthTime(env, 'session_expiry', 0.5, 1, candidate);
    shadowBackupDigest(env, 'invalid', 'secret', candidate);
    expect(candidate).not.toHaveBeenCalled();
  });
  it('compares real SHA-256 snapshot digest equality without logging hashes or payloads', () => {
    const json = JSON.stringify({ app: 'atlas-commerce', tables: { invoices: [{ client: 'private-user', total: 42 }] } });
    const hash = createHash('sha256').update(json).digest('hex');
    const wrong = createHash('sha256').update(json + 'x').digest('hex');
    const compareWords = (...w: number[]) => Number(w.slice(0, 8).every((v, i) => v === w[i + 8]));
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      shadowBackupDigest(env, hash, hash, compareWords);
      shadowBackupDigest(env, hash, wrong, compareWords);
      shadowBackupDigest(env, hash, hash, () => 0);
      expect(() => shadowBackupDigest(env, hash, hash, () => { throw Error('private-token'); })).not.toThrow();
      expect(log.mock.calls.map(call => (call[1] as any).code)).toEqual(['MATCH', 'MATCH', 'MISMATCH', 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain(hash);
      expect(JSON.stringify(log.mock.calls)).not.toContain(wrong);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
  it('compares expiry and DPoP time boundaries and sanitizes failures', () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const issued of [39, 40, 100, 160, 161]) shadowAuthTime(env, 'dpop_time', 100, issued, (now, iat) => Number(Math.abs(now - iat) <= 60));
      for (const expiry of [99, 100, 101]) shadowAuthTime(env, 'session_expiry', 100, expiry, (now, exp) => Number(now < exp));
      shadowAuthTime(env, 'session_expiry', 100, 101, () => 0);
      shadowAuthTime(env, 'session_expiry', 100, 101, () => { throw Error('private-user-token'); });
      expect(log.mock.calls.map(call => (call[1] as any).code)).toEqual([...Array(8).fill('MATCH'), 'MISMATCH', 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
      expect(JSON.stringify(log.mock.calls)).not.toContain('101');
    } finally { log.mockRestore(); }
  });
});

describe('managed restore preferred order shadow subset', () => {
  it('checks selected tables without logging table names and fails softly', async () => {
    const { shadowBackupRestoreOrder } = await import('../lib/rustShadowDiagnostics');
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const before = (a: number, ai: number, b: number, bi: number) => Number(a < b || (a === b && ai < bi));
    try {
      const selected = ['private_child', 'private_other', 'private_parent'];
      const preferred = ['private_parent', 'private_child'];
      const ordered = ['private_parent', 'private_child', 'private_other'];
      const disabled = vi.fn(before);
      shadowBackupRestoreOrder(undefined, selected, preferred, ordered, disabled);
      expect(disabled).not.toHaveBeenCalled();
      shadowBackupRestoreOrder(env, selected, preferred, ordered, before);
      shadowBackupRestoreOrder(env, selected, preferred, selected, before);
      expect(() => shadowBackupRestoreOrder(env, selected, preferred, ordered, () => { throw new Error('private_exception'); })).not.toThrow();
      expect(log.mock.calls.map(call => (call[1] as any).code)).toEqual(['MATCH', 'MISMATCH', 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
});

describe('additional narrow live contract shadows', () => {
  it('matches the initial compatibility predicate for v2, legacy and malformed shapes', async () => {
    const { shadowBackupCompatibility } = await import('../lib/rustShadowDiagnostics');
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const candidate = (app: number, version: number, exported: number, tables: number) => Number(!!app || !!version || (!!exported && !!tables));
    const cases = [
      { app: 'atlas-commerce', version: 2, tables: { invoices: [] } },
      { version: 1 }, { version: 2 }, { version: '2' },
      { exported_at: 'legacy', tables: null }, { exported_at: 'legacy', tables: [] },
      { exported_at: '', tables: {} }, { app: 'other', tables: {} },
    ];
    try {
      for (const payload of cases) {
        const p: any = payload;
        const expected = Boolean(p.app === 'atlas-commerce' || p.version === 2 || p.version === 1 || (p.exported_at && typeof p.tables === 'object'));
        shadowBackupCompatibility(env, payload, expected, candidate);
      }
      expect(log.mock.calls.map(call => (call[1] as any).code)).toEqual(Array(cases.length).fill('MATCH'));
      expect(JSON.stringify(log.mock.calls)).not.toContain('invoices');
    } finally { log.mockRestore(); }
  });
  it('matches lifetime boundary and coercion checks without exposing values', async () => {
    const { shadowSessionPolicy } = await import('../lib/rustShadowDiagnostics');
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const candidate = (now: number, cap: number, abs: number, issued: number, present: number) => Number(Number.isFinite(abs) && !(abs <= now) && !(abs - now > cap) && (!present || !(abs - issued > cap)));
    const cases: [number, number, number, unknown, boolean][] = [
      [100, 10, 110, '100', true], [100, 10, 111, '100', false], [100, 10, 100, null, false],
      [100, 10, 110, '99', false], [100, 10, 110, 'invalid-private-token', true],
      [100, 10, NaN, null, false], [NaN, 10, 110, null, true],
    ];
    try {
      for (const [now, cap, abs, issued, result] of cases) shadowSessionPolicy(env, now, cap, abs, issued, result, candidate);
      shadowSessionPolicy(env, 100, 10, 110, null, true, () => { throw new Error('private-token'); });
      expect(log.mock.calls.map(call => (call[1] as any).code)).toEqual([...Array(cases.length).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
});

describe('restore row and DPoP JTI live subsets', () => {
  it('matches authoritative row validation over malformed and valid rows, without disclosure', async () => {
    const { shadowRestoreRow } = await import('../lib/rustShadowDiagnostics');
    const { validatedRestoreRow } = await import('../lib/restoreAtomicReplacement');
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const cols = new Set(['id', 'note', '_amount', 'constructor', '9wrong', 'é']);
    const candidate = {
      char: (c: number, first: number) => Number((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || (!first && c >= 48 && c <= 57)),
      value: (kind: number, n: number) => Number(kind === 0 || kind === 1 || (kind === 2 && Number.isFinite(n))),
      shape: (object: number, count: number, keys: number, values: number) => Number(!!object && count > 0 && count <= 100 && !!keys && !!values),
    };
    const rows = [{ id: 1, note: 'private-note', _amount: null }, {}, null, [], { missing: 1 }, { id: NaN }, { id: Infinity }, { id: true }, { constructor: 1 }, { '9wrong': 1 }, { é: 'x' }, Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`x${i}`, i]))];
    try {
      for (const row of rows) {
        let accepted = true;
        try { validatedRestoreRow(row, cols); } catch { accepted = false; }
        shadowRestoreRow(env, row, cols, accepted, candidate);
      }
      shadowRestoreRow(env, { note: 'private-note' }, cols, true, { ...candidate, shape: () => { throw Error('private-error'); } });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(rows.length).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
      expect(JSON.stringify(log.mock.calls)).not.toContain('note');
    } finally { log.mockRestore(); }
  });
  it('checks canonical JTI base64url characters, tail bits, and size bounds', async () => {
    const { shadowDpopJti } = await import('../lib/rustShadowDiagnostics');
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const candidate = {
      char: (code: number) => { const n = alphabet.indexOf(String.fromCharCode(code)); return code < 128 && n >= 0 ? n : 255; },
      finish: (len: number, last: number, invalid: number) => Number(!invalid && len > 0 && last < 64 && len % 4 !== 1 && !(len % 4 === 2 && (last & 15)) && !(len % 4 === 3 && (last & 3)) && Math.floor(len * 3 / 4) >= 16 && Math.floor(len * 3 / 4) <= 64),
    };
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const cases: [unknown, boolean][] = [['A'.repeat(22), true], ['A'.repeat(21) + 'B', false], ['A'.repeat(20), false], ['A'.repeat(86), true], ['A'.repeat(87), false], ['A'.repeat(21) + '=', false], ['A'.repeat(21) + 'é', false], [null, false]];
    try {
      for (const [jti, expected] of cases) shadowDpopJti(env, jti, expected, candidate);
      shadowDpopJti(env, 'private-jti-secret', false, { ...candidate, char: () => { throw Error('private-token'); } });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(cases.length).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
      expect(JSON.stringify(log.mock.calls)).not.toContain('AAAAAAAA');
    } finally { log.mockRestore(); }
  });
});

describe('managed restore selection and QR exchange branch subsets', () => {
  it('matches authoritative selection error precedence without logging names', async () => {
    const { shadowRestoreSelection } = await import('../lib/rustShadowDiagnostics');
    const { validateRestoreSelection, SECURITY_SENSITIVE_TABLES } = await import('../lib/restoreAtomicReplacement');
    const { RECEIPT_RESTORE_GROUP, RECEIPT_HISTORY_TABLES } = await import('../lib/restoreReceiptGroup');
    const allow = new Set(['products', 'app_users', ...RECEIPT_RESTORE_GROUP, '9invalid']);
    const candidate = {
      char: (c: number, first: number) => Number((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || (!first && c >= 48 && c <= 57)),
      check: (...f: number[]) => !f[0] || !f[1] || !f[2] || !f[3] || !f[4] ? 1 : !f[5] ? 2 : f[6] ? 3 : f[7] && !f[8] && f[9] ? 4 : 0,
    };
    const cases: [string, string[], Record<string, unknown>][] = [
      ['job', ['products'], { products: [] }],
      ['', ['products'], { products: [] }], ['job', [], {}],
      ['job', ['products', 'products'], { products: [] }],
      ['job', ['9invalid'], { '9invalid': [] }], ['job', ['unknown_private'], { unknown_private: [] }],
      ['job', ['products'], { products: {} }], ['job', ['app_users'], { app_users: [] }],
      ['job', ['products'], { products: [], bill_receipt_lines: [{ secret: 1 }] }],
      ['job', [...RECEIPT_RESTORE_GROUP], Object.fromEntries(RECEIPT_RESTORE_GROUP.map(t => [t, []]))],
    ];
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const [id, order, tables] of cases) {
        let error: unknown = null;
        try { validateRestoreSelection(id, order, tables, allow); } catch (e) { error = e; }
        shadowRestoreSelection(env, id, order, tables, allow, SECURITY_SENSITIVE_TABLES, RECEIPT_RESTORE_GROUP, RECEIPT_HISTORY_TABLES, error, candidate);
      }
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual(Array(cases.length).fill('MATCH'));
      const output = JSON.stringify(log.mock.calls);
      expect(output).not.toContain('unknown_private'); expect(output).not.toContain('products'); expect(output).not.toContain('secret');
    } finally { log.mockRestore(); }
  });
  it('matches QR read-side precedence, including expired reservations, without logging inputs', async () => {
    const { shadowQrExchangeBranch } = await import('../lib/rustShadowDiagnostics');
    const candidate = (status: number, expired: number, reserved: number) => status === 1 ? 1 : status === 2 ? 2 : status === 3 || (expired && !reserved) ? 3 : status === 4 ? 6 : status === 5 ? 4 : 5;
    const cases = [
      { status: 'consumed', expires_at: 1, exchange_reserved: false }, { status: 'denied', expires_at: 1, exchange_reserved: false },
      { status: 'expired', expires_at: 101, exchange_reserved: true }, { status: 'approved', expires_at: 100, exchange_reserved: false },
      { status: 'approved', expires_at: 100, exchange_reserved: true }, { status: 'claimed', expires_at: 101 },
      { status: 'pending', expires_at: 101 },
    ];
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      cases.forEach((qr, i) => shadowQrExchangeBranch(env, qr, 100, [1, 2, 3, 3, 6, 4, 5][i], candidate));
      shadowQrExchangeBranch(env, cases[0], 100, 1, () => { throw new Error('private-token'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(cases.length).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
      expect(JSON.stringify(log.mock.calls)).not.toContain('consumed');
    } finally { log.mockRestore(); }
  });
});

describe('DPoP field equality shadows', () => {
  it('matches method, canonical-target host flag and optional ath decisions without leaks', async () => {
    const { shadowDpopField } = await import('../lib/rustShadowDiagnostics');
    const candidate = {
      equal: (a: number, b: number) => Number(a === b), method: (n: number) => Number(n >= 65 && n <= 90),
      check: (kind: number, exp: number, actual: number, strings: number, len: number, units: number, host: number, method: number) =>
        Number(kind === 2 && !exp ? !actual : !!(exp && actual && strings && len && units && host && (kind !== 0 || method))),
    };
    const cases: [0 | 1 | 2, unknown, boolean, unknown, boolean, boolean, boolean][] = [
      [0, 'POST', true, 'POST', true, true, true], [0, 'POST', true, 'GET', true, true, false],
      [0, 'post', true, 'post', true, true, false], [0, '', true, '', true, true, false],
      [1, 'https://private.test/a', true, 'https://private.test/a', true, true, true],
      [1, 'https://private.test/b', true, 'https://private.test/a', true, true, false],
      [1, 'https://private.test/a', true, 'https://private.test/a', true, false, false],
      [2, 'private-hash', true, 'private-hash', true, true, true], [2, 'private-hash', true, 'other', true, true, false],
      [2, undefined, false, undefined, false, true, true], [2, null, true, undefined, false, true, false],
    ];
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const [kind, a, ap, b, bp, host, expected] of cases) shadowDpopField(env, kind, a, ap, b, bp, host, expected, candidate);
      shadowDpopField(env, 2, 'private-hash', true, 'private-hash', true, true, true, { ...candidate, equal: () => { throw Error('private-token'); } });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(cases.length).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
});

describe('stored session row binding subset', () => {
  it('compares strict revoked, origin, username and role bindings without logging them', async () => {
    const { shadowSessionBindings } = await import('../lib/rustShadowDiagnostics');
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const candidate = (active: number, origin: number, user: number, role: number) => Number(!!(active && origin && user && role));
    const base = { revoked: 0, origin: 'private-origin', username: 'private-user', role: 'private-role' };
    try {
      for (const row of [base, { ...base, revoked: '0' }, { ...base, origin: 'wrong' }, { ...base, username: 'wrong' }, { ...base, role: 'wrong' }]) {
        shadowSessionBindings(env, row, base.origin, base.username, base.role, candidate);
      }
      shadowSessionBindings(env, base, base.origin, base.username, base.role, () => { throw new Error('private-token'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(5).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
});

describe('restore size and challenge input shadows', () => {
  it('checks atomic and staged byte/row boundaries using serialized Worker inputs', async () => {
    const { shadowRestoreSize } = await import('../lib/rustShadowDiagnostics');
    const { assertAtomicRestoreSize } = await import('../lib/restoreAtomicReplacement');
    const { assertStagedRestoreSize } = await import('../lib/restoreStagedReplacement');
    const cmp = (rows: number, bytes: number, maxRows: number, maxBytes: number) => Number(!(rows > maxRows || bytes > maxBytes));
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const [count, staged] of [[0, false], [5000, false], [5001, false], [5001, true]] as const) {
        const tables = { private_table: Array(count).fill(null) }, order = ['private_table'];
        let expected = true;
        try { if (staged) assertStagedRestoreSize(order, tables); else assertAtomicRestoreSize(order, tables); } catch { expected = false; }
        shadowRestoreSize(env, order, tables, staged ? 50000 : 5000, staged ? 33554432 : 8388608, expected, cmp);
      }
      const tables = { private_table: ['private-value'] };
      const bytes = new TextEncoder().encode(JSON.stringify({ order: ['private_table'], tables })).length;
      shadowRestoreSize(env, ['private_table'], tables, 5, bytes, true, cmp);
      shadowRestoreSize(env, ['private_table'], tables, 5, bytes - 1, false, cmp);
      shadowRestoreSize(env, ['private_table'], tables, 5, bytes, true, () => { throw Error('private-error'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(6).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
  it('checks deny, browser confirmation, token type and UTF-16 length', async () => {
    const { shadowChallengeRequest } = await import('../lib/rustShadowDiagnostics');
    const candidate = (decision: number, browser: number, confirmed: number, isString: number, len: number) => Number(decision === 1 || (decision === 2 && (!browser || !!confirmed) && !!isString && len > 0 && len <= 2048));
    const cases: [unknown, unknown, unknown, unknown, boolean][] = [
      ['deny', 'system_browser', false, null, true], ['invalid', 'native', true, 'token', false],
      ['approve', 'system_browser', false, 'private-token', false], ['approve', 'system_browser', true, 'private-token', true],
      ['approve', 'native', false, '', false], ['approve', 'native', false, 'x'.repeat(2048), true],
      ['approve', 'native', false, 'x'.repeat(2049), false], ['approve', 'native', false, 12, false],
    ];
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const [decision, presentation, confirmed, token, expected] of cases) shadowChallengeRequest(env, decision, presentation, confirmed, token, expected, candidate);
      shadowChallengeRequest(env, 'approve', 'native', false, 'private-token', true, () => { throw Error('private-error'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(cases.length).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
  it('checks DPoP nonce and optional transaction bindings without logging them', async () => {
    const { shadowDpopField } = await import('../lib/rustShadowDiagnostics');
    const candidate = {
      equal: (a: number, b: number) => Number(a === b), method: (n: number) => Number(n >= 65 && n <= 90),
      check: (kind: number, exp: number, actual: number, strings: number, len: number, units: number, host: number, method: number) => Number((kind === 2 || kind === 3) && !exp ? !actual : !!(exp && actual && strings && len && units && host && (kind !== 0 || method))),
    };
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      shadowDpopField(env, 4, 'private-nonce', true, 'private-nonce', true, true, true, candidate);
      shadowDpopField(env, 4, 'private-nonce', true, 'other', true, true, false, candidate);
      shadowDpopField(env, 3, undefined, false, undefined, false, true, true, candidate);
      shadowDpopField(env, 3, 'private-id', true, undefined, false, true, false, candidate);
      shadowDpopField(env, 3, 'private-id', true, 'private-id', true, true, true, candidate);
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual(Array(5).fill('MATCH'));
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
});

describe('evidence structure and DPoP header shadows', () => {
  it('checks evidence schema and typed-row counts without logging table names', async () => {
    const { shadowBackupEvidenceShape } = await import('../lib/rustShadowDiagnostics');
    const candidate = (c: number, s: number, schema: number, obj: number, actual: number, expected: number, entries: number) => c !== s || !schema ? 1 : !obj || actual !== expected || !entries ? 2 : 0;
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const names = ['private_table'], schema = { private_table: 'CREATE TABLE x' }, tables = { private_table: [{ private: 1 }] };
      for (const typed of [{ private_table: { columns: ['id'], rows: [[]] } }, {}, { private_table: { columns: ['id'], rows: [] } }, null]) {
        shadowBackupEvidenceShape(env, names, schema, tables, names, typed, candidate);
      }
      shadowBackupEvidenceShape(env, names, {}, tables, names, null, candidate);
      shadowBackupEvidenceShape(env, names, schema, tables, names, {}, () => { throw new Error('private-secret'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(5).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
  it('checks DPoP JOSE header and public JWK structural requirements without logging inputs', async () => {
    const { shadowDpopHeader } = await import('../lib/rustShadowDiagnostics');
    const candidate = (mask: number, extra: number, typ: number, alg: number, obj: number, keyMask: number, keyExtra: number, kty: number, crv: number) => Number(mask === 7 && !extra && !!typ && !!alg && !!obj && keyMask === 15 && !keyExtra && !!kty && !!crv);
    const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: { kty: 'EC', crv: 'P-256', x: 'private-x', y: 'private-y' } };
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const h of [header, { ...header, typ: 'JWT' }, { ...header, jwk: { ...header.jwk, d: 'private-key' } }, { ...header, jwk: null }, { typ: 'dpop+jwt' }]) shadowDpopHeader(env, h, candidate);
      shadowDpopHeader(env, header, () => { throw Error('private-token'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(5).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
});

describe('staged restore string and limit subsets', () => {
  it('compares surrogate pairs, lone surrogates and row/run limits without logging values', async () => {
    const { shadowStagedSurrogates, shadowStagedLimit } = await import('../lib/rustShadowDiagnostics');
    const classify = (n: number) => n >= 0xd800 && n <= 0xdbff ? 1 : n >= 0xdc00 && n <= 0xdfff ? 2 : 0;
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const [s, valid] of [['private', true], ['\ud800\udc00', true], ['\ud800', false], ['\udc00', false], ['\ud800\ud800', false], ['\ud800x', false]] as const) shadowStagedSurrogates(env, [s], valid, classify);
      for (const [n, valid] of [[400, true], [401, false]] as const) shadowStagedLimit(env, n, 400, valid, (v, limit) => Number(!(v > limit)));
      shadowStagedSurrogates(env, ['private'], true, () => { throw new Error('private-error'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(8).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
});

describe('QR actor create and partial snapshot sentinel contracts', () => {
  it('compares real actor create predicate across creator, TTL, token and shape boundaries', async () => {
    const { shadowQrCreateInput } = await import('../lib/rustShadowDiagnostics');
    const { validQrCreateInput } = await import('../../services/rivet-actors/auth-qr-contract.js');
    const base = { token: 'a'.repeat(48), username: '', role: '', created_by: 'desktop-v3', request_id: 'private-id', expires_at: 1001 };
    const candidate = (token: number, user: number, role: number, creator: number, request: number, expiry: number, kind: number, hasUser: number, hasRole: number, hasRequest: number) => Number(!!(token && user && role && creator && request && expiry) && (kind === 1 ? !hasUser && !hasRole && !hasRequest : kind === 2 ? !hasUser && !hasRole && !!hasRequest : !!hasUser && !!hasRole && !hasRequest));
    const cases: [any, boolean][] = [
      [base, true], [{ ...base, token: 'b'.repeat(64) }, true], [{ ...base, token: 'z'.repeat(48) }, false],
      [{ ...base, expires_at: 1000 }, false], [{ ...base, expires_at: 901000 }, true], [{ ...base, expires_at: 901001 }, false],
      [{ ...base, request_id: '' }, false], [{ ...base, username: 'private-user' }, false],
      [{ ...base, created_by: 'pc-login', request_id: null }, true], [{ ...base, created_by: 'pc-login' }, false],
      [{ ...base, created_by: 'owner', request_id: null, username: 'private-user', role: 'owner' }, true],
      [{ ...base, created_by: 'owner', request_id: null }, false],
    ];
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const [input, expected] of cases) { expect(validQrCreateInput(input, 1000)).toBe(expected); shadowQrCreateInput(env, input, 1000, candidate); }
      shadowQrCreateInput(env, base, 1000, () => { throw Error('private-token'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(cases.length).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private'); expect(JSON.stringify(log.mock.calls)).not.toContain(base.token);
    } finally { log.mockRestore(); }
  });
  it('compares absent table marker and malformed values without logging names or values', async () => {
    const { shadowAbsentTableSentinel } = await import('../lib/rustShadowDiagnostics');
    const candidate = (object: number, count: number, marker: number) => Number(!!object && count === 1 && !!marker);
    const cases: [unknown, boolean][] = [[{ error: 'table_missing_or_skip' }, true], [{ error: 'table_missing_or_skip', secret: 'x' }, false], [{ error: 'other' }, false], [null, false], [[], false], ['private', false]];
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const [input, expected] of cases) shadowAbsentTableSentinel(env, input, expected, candidate);
      shadowAbsentTableSentinel(env, {}, false, () => { throw Error('private-token'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(cases.length).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private'); expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    } finally { log.mockRestore(); }
  });
});

describe('QR actor terminal status mapping', () => {
  it('compares all terminal and nonterminal statuses without logging them', async () => {
    const { shadowQrTerminal } = await import('../lib/rustShadowDiagnostics');
    const { qrTerminalCode } = await import('../../services/rivet-actors/auth-qr-contract.js');
    const cases: [unknown, unknown][] = [['expired', 'EXPIRED'], ['denied', 'DENIED'], ['consumed', 'USED'], ['claimed', null], ['pending', null], ['approved', null], ['private-value', null], [null, null]];
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const [status, code] of cases) { expect(qrTerminalCode(status)).toBe(code); shadowQrTerminal(env, status, n => n); }
      shadowQrTerminal(env, 'private-value', () => { throw Error('private-secret'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(cases.length).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
});

describe('managed snapshot table filter', () => {
  it('matches selected/preserved order across unknown, internal, missing and malformed values', async () => {
    const { shadowRestoreTableFilter } = await import('../lib/rustShadowDiagnostics');
    const candidate = (allowed: number, ident: number, array: number, partial: number, sensitive: number) => !allowed || !ident || !array ? 0 : partial && sensitive ? 2 : 1;
    const tables = { invoices: [], app_users: [{ secret: 'private' }], sqlite_internal: [], missing: { error: 'table_missing_or_skip' }, products: [], '9invalid': [] };
    const allow = new Set(['invoices', 'app_users', 'missing', 'products', '9invalid']), security = new Set(['app_users']);
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      shadowRestoreTableFilter(env, tables, allow, true, security, new Set(), ['invoices', 'products'], ['app_users'], candidate);
      shadowRestoreTableFilter(env, tables, allow, false, security, new Set(), ['invoices', 'app_users', 'products'], [], candidate);
      shadowRestoreTableFilter(env, tables, allow, true, security, new Set(), ['products', 'invoices'], ['app_users'], candidate);
      shadowRestoreTableFilter(env, tables, allow, true, security, new Set(), [], [], () => { throw Error('private-token'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual(['MATCH', 'MATCH', 'MISMATCH', 'CANDIDATE_ERROR']);
      const output = JSON.stringify(log.mock.calls); expect(output).not.toContain('private'); expect(output).not.toContain('invoices');
    } finally { log.mockRestore(); }
  });
});

describe('actor status-only, encrypted envelope and DPoP claim-key shadows', () => {
  it('matches actor status gates independently of transactional outcomes', async () => {
    const { shadowQrStatusEligibility } = await import('../lib/rustShadowDiagnostics');
    const { qrStatusEligibility } = await import('../../services/rivet-actors/auth-qr-contract.js');
    const candidate = (action: number, status: number) => action === 0 ? (status === 1 || status === 2 ? 0 : 1) : action === 1 ? (status === 2 ? 0 : 2) : status === 3 ? 0 : 3;
    const statuses = ['pending', 'claimed', 'approved', 'expired', 'denied', 'consumed', 'private-state'];
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      expect(qrStatusEligibility('claim', 'pending')).toBeNull();
      expect(qrStatusEligibility('bind', 'approved')).toBe('USED');
      expect(qrStatusEligibility('approve', 'pending')).toBe('NOT_CLAIMED');
      expect(qrStatusEligibility('consume', 'pending')).toBe('WAIT');
      for (const status of statuses) shadowQrStatusEligibility(env, status, candidate);
      shadowQrStatusEligibility(env, 'private-state', () => { throw new Error('private-token'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(statuses.length).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
  it('covers ABK1/ABK2 lengths and malformed prefixes without logging bytes', async () => {
    const { shadowBackupEnvelope } = await import('../lib/rustShadowDiagnostics');
    const candidate = (len: number, a: number, b: number, k: number, v: number) => Number(len > 16 && a === 65 && b === 66 && k === 75 && (v === 49 || v === 50));
    const cases: [number[], boolean][] = [ [[65,66,75,49,...Array(13).fill(0)], true], [[65,66,75,50,...Array(13).fill(0)], true], [[65,66,75,49,...Array(12).fill(0)], false], [[65,66,75,51,...Array(13).fill(0)], false], [[], false] ];
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const [bytes, valid] of cases) shadowBackupEnvelope(env, new Uint8Array(bytes), valid, candidate);
      shadowBackupEnvelope(env, new Uint8Array([99]), false, () => { throw Error('private-token'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(cases.length).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
  it('checks required and optional claim keys and rejects unknown extensions', async () => {
    const { shadowDpopClaimKeys } = await import('../lib/rustShadowDiagnostics');
    const candidate = (mask: number, unknown: number) => Number(mask === 31 && !unknown);
    const base = { jti: 'private-jti', htm: 'POST', htu: 'private-target', iat: 1, nonce: 'private-nonce' };
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const claims of [base, { ...base, ath: 'private-hash', atlas_txn: 'private-id' }, { ...base, extra: true }, { htm: 'GET' }]) shadowDpopClaimKeys(env, claims, candidate);
      shadowDpopClaimKeys(env, base, () => { throw Error('private-token'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual(['MATCH', 'MATCH', 'MATCH', 'MATCH', 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
});

describe('QR predicate, scrub-action and JSON budget subsets', () => {
  it('matches reservation grace, reviewer and device predicates without logging identities', async () => {
    const { shadowQrPredicates } = await import('../lib/rustShadowDiagnostics');
    const { qrHasReservation, qrOtherDevice, qrCanReview, qrConsumeDeviceMismatch } = await import('../../services/rivet-actors/auth-qr-contract.js');
    const candidate = { reservation: (p: number, e: number, n: number) => Number(!!p && n <= e + 30000), device: (_: number, relevant: number, stored: number, equal: number) => Number(!!relevant && !!stored && !equal), review: (same: number, owner: number, admin: number) => Number(!!(same || owner || admin)) };
    const base = { reserved: 1, expiry: 100, now: 30100, status: 'claimed', stored: 'private-fp', incoming: 'other', creator: 'private-user', username: 'other', role: 'user' };
    const cases = [base, { ...base, now: 30101 }, { ...base, reserved: null }, { ...base, incoming: base.stored }, { ...base, role: 'admin' }, { ...base, creator: 'pc-login' }, { ...base, stored: '' }];
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      expect(qrHasReservation(1, 100, 30100)).toBe(true); expect(qrHasReservation(1, 100, 30101)).toBe(false);
      expect(qrOtherDevice('claimed', 'a', 'b')).toBe(true); expect(qrCanReview('a', 'b', 'owner')).toBe(true);
      expect(qrConsumeDeviceMismatch('pc-login', 'a', 'b')).toBe(false);
      for (const input of cases) shadowQrPredicates(env, input, candidate);
      shadowQrPredicates(env, base, { ...candidate, reservation: () => { throw new Error('private-token'); } });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(cases.length).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
  it('compares scrub action branches and parser budgets without logging inputs', async () => {
    const { shadowScrubAction, shadowStrictJsonBudget } = await import('../lib/rustShadowDiagnostics');
    const action = (kind: number, user: number, entity: number) => kind === 1 ? (user ? 2 : 0) : user || (kind === 2 && entity) ? 1 : 0;
    const budget = (depth: number, nodes: number) => Number(depth <= 8 && nodes <= 100);
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const [kind, user, entity, expected] of [[1,true,false,2], [1,false,true,0], [2,false,true,1], [0,false,true,0], [0,true,false,1]] as const) shadowScrubAction(env, kind, user, entity, expected, action);
      for (const [depth, count, expected] of [[8,100,true], [9,2,false], [1,101,false]] as const) shadowStrictJsonBudget(env, depth, count, expected, budget);
      shadowScrubAction(env, 1, true, false, 2, () => { throw new Error('private-row'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual([...Array(8).fill('MATCH'), 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
});

describe('strict proof JSON raw-input shadow', () => {
  it('is sampled, fail-soft, and never logs raw proofs or errors', async () => {
    const { shadowStrictProofJson } = await import('../lib/rustShadowDiagnostics');
    const candidate = vi.fn((s: string) => s === '{"private":1}');
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      shadowStrictProofJson(undefined, '{"private":1}', true, candidate);
      expect(candidate).not.toHaveBeenCalled();
      shadowStrictProofJson(env, '{"private":1}', true, candidate);
      shadowStrictProofJson(env, '{"private":1}', false, candidate);
      shadowStrictProofJson(env, '{"private":1}', true, () => { throw Error('private-secret'); });
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual(['MATCH', 'MISMATCH', 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
});

describe('raw snapshot account scrub Worker contract', () => {
  it('retains untouched payloads and does not traverse nested unrelated fields', async () => {
    const { scrubAccountFromBackupPayload } = await import('../routes/backups');
    const snapshot = { tables: { products: [{ username: 'alice', nested: { username: 'alice' } }], audit_log: [{ username: 'bob', nested: { entity: 'alice' } }] }, r2_object_keys: ['agent-chats/alicia/x'] };
    const original = structuredClone(snapshot);
    expect(scrubAccountFromBackupPayload(snapshot, 'alice')).toEqual({ payload: original, changed: false });
  });
  it('redacts employee links and removes matching usernames, requested_by and audit entity rows', async () => {
    const { scrubAccountFromBackupPayload } = await import('../routes/backups');
    const snapshot = { tables: {
      employees: [{ user_username: '  ALICE  ', badge_code: 'private', id: 1 }, { user_username: 'alice', id: 2 }, { user_username: 'bob', id: 3 }],
      app_users: [{ username: 'alice' }, { username: 'bob' }, null],
      assist_prop: [{ requested_by: 'ALICE' }, { username: 'bob', requested_by: 'alice' }],
      audit_log: [{ entity: ' Alice ' }, { entity: 'bob' }],
    }, r2_object_keys: ['agent-chats/v2/ALICE/thread', 'agent-chats/alice/other', 'agent-chats/bob/other'] };
    const { payload, changed } = scrubAccountFromBackupPayload(snapshot, ' alice ');
    expect(changed).toBe(true);
    expect(payload.tables.employees).toEqual([{ user_username: '', badge_code: '', id: 1 }, { user_username: '', id: 2 }, { user_username: 'bob', id: 3 }]);
    expect(payload.tables.app_users).toEqual([{ username: 'bob' }, null]);
    expect(payload.tables.assist_prop).toEqual([{ username: 'bob', requested_by: 'alice' }]);
    expect(payload.tables.audit_log).toEqual([{ entity: 'bob' }]);
    expect(payload.r2_object_keys).toEqual(['agent-chats/bob/other']);
  });
  it('preserves ECMAScript trimming, Unicode lowercase, coercion and exact path-prefix semantics', async () => {
    const { scrubAccountFromBackupPayload } = await import('../routes/backups');
    const snapshot = { tables: {
      employees: [{ user_username: '\ufeffİ\u00a0', badge_code: 'private' }, { user_username: 'ΟΣ' }],
      app_users: [{ username: 'i\u0307' }, { username: 'ος' }, { username: 42 }, { username: [] }, { username: 'x' }],
      trusted_devices: [{ username: '', requested_by: ' 42 ' }, { username: 'not-42', requested_by: 42 }],
    }, r2_object_keys: ['agent-chats/v2/İ/x', 'agent-chats/ος/x', 'agent-chats/42/x', 'agent-chats/420/x'] };
    const { payload, changed } = scrubAccountFromBackupPayload(snapshot, ['İ', 'ΟΣ', '42']);
    expect(changed).toBe(true);
    expect(payload.tables.employees).toEqual([{ user_username: '', badge_code: '' }, { user_username: '' }]);
    expect(payload.tables.app_users).toEqual([{ username: [] }, { username: 'x' }]);
    expect(payload.tables.trusted_devices).toEqual([{ username: 'not-42', requested_by: 42 }]);
    expect(payload.r2_object_keys).toEqual(['agent-chats/420/x']);
  });
  it('leaves invalid or empty targets and non-array table values unchanged', async () => {
    const { scrubAccountFromBackupPayload } = await import('../routes/backups');
    const snapshot = { tables: { app_users: { error: 'table_missing_or_skip' }, employees: [] }, r2_object_keys: null };
    expect(scrubAccountFromBackupPayload(snapshot, [' ', '\ufeff'])).toEqual({ payload: snapshot, changed: false });
    expect(scrubAccountFromBackupPayload(snapshot, 'alice')).toEqual({ payload: snapshot, changed: false });
    expect(scrubAccountFromBackupPayload(null, 'alice')).toEqual({ payload: null, changed: false });
  });
});

describe('raw snapshot scrub shadow', () => {
  it('is default-off, fail-soft and never logs raw snapshots or errors', async () => {
    const { shadowRawSnapshotScrub } = await import('../lib/rustShadowDiagnostics');
    const { scrubAccountFromBackupPayload } = await import('../routes/backups');
    const input = { tables: { employees: [{ user_username: 'private-user', badge_code: 'private-code' }] } };
    const reference = (payload: any, names: any) => scrubAccountFromBackupPayload(payload, names);
    const correct = (raw: string) => { const { payload, usernames } = JSON.parse(raw); return reference(payload, usernames); };
    const candidate = vi.fn(correct);
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      shadowRawSnapshotScrub(undefined, input, 'private-user', reference, candidate);
      expect(candidate).not.toHaveBeenCalled();
      shadowRawSnapshotScrub(env, input, 'private-user', reference, candidate);
      shadowRawSnapshotScrub(env, input, 'private-user', reference, () => ({}));
      shadowRawSnapshotScrub(env, input, 'private-user', reference, () => { throw Error('private-error'); });
      expect(input.tables.employees[0].badge_code).toBe('private-code');
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual(['MATCH', 'MISMATCH', 'CANDIDATE_ERROR']);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
});

describe('compiled Rust raw snapshot scrub parity', () => {
  it.skipIf(process.env.ATLAS_REQUIRE_WASM !== '1' && !existsSync('worker/wasm/atlas_backup.wasm'))('matches the live Worker for raw Unicode, coercion, row, prefix and preservation vectors', async () => {
    const mod = await WebAssembly.compile(new Uint8Array(readFileSync('worker/wasm/atlas_backup.wasm')));
    const { scrubAccountFromBackupPayload } = await import('../routes/backups');
    const run = (payload: unknown, usernames: unknown) => {
      const raw = JSON.stringify({ payload, usernames });
      const e = new WebAssembly.Instance(mod, {}).exports;
      const memory = e.memory as WebAssembly.Memory;
      const ptr = Number((e.backup_scrub_alloc_v1 as Function)(raw.length));
      let out = 0, length = 0;
      try {
        const units = new Uint16Array(memory.buffer, ptr, raw.length);
        for (let i = 0; i < raw.length; i++) units[i] = raw.charCodeAt(i);
        out = Number((e.backup_scrub_run_v1 as Function)(ptr, raw.length));
        expect(out).toBeGreaterThan(0);
        const h = new Uint16Array(memory.buffer, out, 2); length = h[0] + h[1] * 65536;
        const data = new Uint16Array(memory.buffer, out + 4, length);
        let json = ''; for (let i = 0; i < data.length; i += 8192) json += String.fromCharCode(...data.subarray(i, i + 8192));
        return JSON.parse(json);
      } finally {
        if (out) (e.backup_scrub_free_v1 as Function)(out, length + 2);
        (e.backup_scrub_free_v1 as Function)(ptr, raw.length);
        new Uint8Array(memory.buffer).fill(0);
      }
    };
    const cases: [any, any][] = [
      [{ tables: { products: [{ username: 'alice', nested: { username: 'alice' } }] } }, 'alice'],
      [{ tables: { employees: [{ user_username: ' ALICE ', badge_code: 'x', id: 1 }, { user_username: 'bob' }], app_users: [{ username: 'alice' }, null, { username: 'bob' }], audit_log: [{ entity: 'alice' }, { entity: 'bob' }], assist_prop: [{ requested_by: 'ALICE' }, { username: 'bob', requested_by: 'alice' }] }, r2_object_keys: ['agent-chats/v2/ALICE/x', 'agent-chats/bob/x'] }, ' alice '],
      [{ tables: { employees: [{ user_username: '\ufeffİ\u00a0', badge_code: 'x' }, { user_username: 'ΟΣ' }], app_users: [{ username: 'i\u0307' }, { username: 'ος' }, { username: 42 }, { username: [] }, { username: 'x' }], trusted_devices: [{ username: '', requested_by: ' 42 ' }, { username: 'other', requested_by: 42 }] }, r2_object_keys: ['agent-chats/v2/İ/x', 'agent-chats/ος/x', 'agent-chats/42/x', 'agent-chats/420/x'] }, ['İ', 'ΟΣ', '42']],
      [{ tables: { app_users: { error: 'table_missing_or_skip' }, employees: [] }, r2_object_keys: null }, [' ', '\ufeff']],
      [{ tables: { app_users: [{ username: true }, { username: [1, 2] }, { username: { x: 1 } }, { username: null }] } }, ['true', '1,2', '[object Object]']],
      [{ version: 1, tables: { products: [{ id: 9007199254740992, amount: 1.2345678901234567, label: '漢😀', nested: { '2': 'b', '10': 'a' } }], employees: [] } }, 'nobody'],
      [{ version: 2, tables: { app_users: [{ username: 'é' }, { username: 'e\u0301' }], products: [{ price: -0.000000123 }] } }, 'é'],
      [null, 'alice'],
    ];
    for (const [payload, names] of cases) expect(run(payload, names)).toEqual(scrubAccountFromBackupPayload(structuredClone(payload), structuredClone(names)));
    const { shadowRawSnapshotScrub } = await import('../lib/rustShadowDiagnostics');
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const [payload, names] of cases) shadowRawSnapshotScrub(env, payload, names, (copy, targets) => scrubAccountFromBackupPayload(copy, targets));
      expect(log.mock.calls.map(c => (c[1] as any).code)).toEqual(Array(cases.length).fill('MATCH'));
      expect(JSON.stringify(log.mock.calls)).not.toContain('alice');
    } finally { log.mockRestore(); }
  });
});
