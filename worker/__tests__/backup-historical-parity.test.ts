import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { canonicalJson, hashCanonicalPayload } from '../lib/idempotency';
import { decryptBackupBytes, encryptBackupBody } from '../routes/backups';

// Synthetic fixtures only. The Rust recovery adapter receives host-parsed
// structure and host-computed hashes; it is not a raw archive parser.
it('round-trips synthetic legacy plain, ABK1, ABK2 and JSON recovery envelopes', async () => {
  const env = { BACKUP_ENCRYPTION_KEY: 'synthetic-test-key' };
  for (const version of [1, 2]) {
    const archive = { app: 'atlas-commerce', version, tables: { clients: [{ id: 1, name: 'é 漢 😀' }], invoices: [] } };
    const json = JSON.stringify(archive);
    expect(await decryptBackupBytes(env, json)).toEqual(archive);
    // Historical ABK1 and its legacy uncompressed JSON envelope.
    vi.stubGlobal('CompressionStream', undefined);
    try {
      const legacy = await encryptBackupBody(env, json);
      if (!legacy.ok) throw new Error('synthetic encryption failed');
      expect(legacy.fmt).toBe('ABK1');
      expect(await decryptBackupBytes(env, legacy.bytes)).toEqual(archive);
      expect(await decryptBackupBytes(env, legacy.envelopeJson)).toEqual(archive);
    } finally { vi.unstubAllGlobals(); }
    const current = await encryptBackupBody(env, json);
    if (!current.ok) throw new Error('synthetic encryption failed');
    expect(current.fmt).toBe('ABK2');
    expect(await decryptBackupBytes(env, current.bytes)).toEqual(archive);
    expect(await decryptBackupBytes(env, current.envelopeJson)).toEqual(archive);
    const corrupt = current.bytes.slice(); corrupt[corrupt.length - 1] ^= 1;
    expect(await decryptBackupBytes(env, corrupt)).toBeNull();
    expect(await decryptBackupBytes({ BACKUP_ENCRYPTION_KEY: 'wrong-synthetic-key' }, current.envelopeJson)).toBeNull();
  }
});

it('stabilizes Worker canonical digest under key permutations, preserving array order and JS numbers', async () => {
  const inputs = [
    [JSON.parse('{"z":[3,2],"a":{"é":1,"x":0}}'), JSON.parse('{"a":{"x":-0,"é":1},"z":[3,2]}')],
    [JSON.parse('{"10":1,"2":2,"01":3,"😀":"\\ud800"}'), JSON.parse('{"😀":"\\ud800","01":3,"2":2,"10":1}')],
    [JSON.parse('{"n":9007199254740993,"d":1.2300e-7}'), JSON.parse('{"d":0.000000123,"n":9007199254740992}')],
  ];
  for (const [left, right] of inputs) {
    expect(canonicalJson(left)).toBe(canonicalJson(right));
    const digest = createHash('sha256').update(canonicalJson(left)).digest('hex');
    expect(await hashCanonicalPayload(left)).toBe(digest);
    expect(await hashCanonicalPayload(right)).toBe(digest);
  }
  expect(await hashCanonicalPayload({ a: [1, 2] })).not.toBe(await hashCanonicalPayload({ a: [2, 1] }));
  // Worker JSON.parse keeps the final duplicate key; strict Rust diagnostic
  // parser rejects duplicates (see rust-phase3-wasm). Not equivalent parsers.
  expect(JSON.parse('{"a":1,"a":2}')).toEqual({ a: 2 });
});
