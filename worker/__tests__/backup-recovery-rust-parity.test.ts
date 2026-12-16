import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createPreRestoreBackupEvidence, encryptBackupBody } from '../routes/backups';

const required = process.env.ATLAS_REQUIRE_AUTH_CORE_CONTRACT === '1';
const hasCargo = spawnSync('cargo', ['--version']).status === 0;
const binary = resolve('rust/target/debug/examples/recovery_contract');
const base = {
  exported_at: '2026-10-01T00:00:00.000Z', version: 2, app: 'atlas-commerce',
  tables: { invoices: [{ id: 9, client_id: 1 }], clients: [{ id: 1, name: 'Example' }] },
  r2_object_keys: [],
  d1_schema: { invoices: 'CREATE TABLE invoices(id INTEGER, client_id INTEGER REFERENCES clients(id))', clients: 'CREATE TABLE clients(id INTEGER, name TEXT)' },
  d1_typed: {
    invoices: { columns: ['id', 'client_id'], rows: [[['integer', '9'], ['integer', '1']]] },
    clients: { columns: ['id', 'name'], rows: [[['integer', '1'], ['text', '4578616D706C65']]] },
  },
};

describe.skipIf(!hasCargo && !required)('recovery evidence Rust subset versus Worker', () => {
  beforeAll(() => {
    if (!hasCargo) throw new Error('Cargo required for recovery parity');
    const result = spawnSync('cargo', ['build', '--manifest-path', 'rust/Cargo.toml', '--locked', '-p', 'atlas-backup', '--example', 'recovery_contract'], { encoding: 'utf8', timeout: 120000 });
    if (result.status !== 0) throw new Error(result.stderr);
  }, 130000);

  it('checks actual v2 encrypted evidence, full-payload hash and typed/schema shape', async () => {
    const valid = structuredClone(base);
    const noSchema = structuredClone(base); noSchema.d1_schema.invoices = '';
    const badTyped = structuredClone(base); badTyped.d1_typed.invoices.rows = [];
    const wrongApp = structuredClone(base); wrongApp.app = 'other';
    const extraSchema = structuredClone(base); Object.assign(extraSchema.d1_schema, { extra: 'CREATE TABLE extra(id INTEGER)' });
    const extraTyped = structuredClone(base); Object.assign(extraTyped.d1_typed, { extra: { columns: ['id'], rows: [] } });
    for (const [payload, badHash, ok] of [[valid, false, true], [noSchema, false, false], [badTyped, false, false], [wrongApp, false, false], [extraSchema, false, false], [extraTyped, false, false], [valid, true, false]] as const) {
      const json = JSON.stringify(payload);
      const env: any = { BACKUP_ENCRYPTION_KEY: 'only-for-test' };
      const encrypted = await encryptBackupBody(env, json);
      if (!encrypted.ok) throw new Error(encrypted.error);
      const actualHash = createHash('sha256').update(json).digest('hex');
      expect(encrypted.sha256).toBe(actualHash);
      const claimed = badHash ? '0'.repeat(64) : encrypted.sha256;
      env.IMAGES = { get: async () => ({ arrayBuffer: async () => new Uint8Array(encrypted.bytes).buffer }) };
      const create = () => createPreRestoreBackupEvidence(env, 'owner', async (_env: any, opts: any) => ({ ok: true, key: opts.recoveryKey, skipped: false, snapshot_sha256: claimed }));
      if (ok) await expect(create()).resolves.toMatchObject({ sha256: claimed });
      else await expect(create()).rejects.toThrow('PRE_RESTORE_BACKUP_FAILED');
      const a = payload.d1_typed.invoices, b = payload.d1_typed.clients;
      const args = [payload.app, String(payload.version), claimed, actualHash, String(payload.tables.invoices.length), payload.d1_schema.invoices, String(a.rows.length), String(Array.isArray(a.columns) && Array.isArray(a.rows)), String(payload.tables.clients.length), payload.d1_schema.clients, String(b.rows.length), String(Array.isArray(b.columns) && Array.isArray(b.rows)), 'normal', json, String(Object.keys(payload.d1_schema).length), String(Object.keys(payload.d1_typed).length)];
      const result = spawnSync(binary, args, { encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe(ok ? 'clients,invoices' : 'error');
      if (ok) for (const edge of ['cycle', 'missing']) {
        const changed = args.slice(); changed[12] = edge;
        expect(spawnSync(binary, changed, { encoding: 'utf8' }).stdout.trim()).toBe('error');
      }
    }
  });

  it('documents that Worker evidence currently accepts a legacy version that the Rust candidate rejects', async () => {
    const payload = { ...structuredClone(base), version: 1 };
    const json = JSON.stringify(payload);
    const env: any = { BACKUP_ENCRYPTION_KEY: 'only-for-test' };
    const encrypted = await encryptBackupBody(env, json);
    if (!encrypted.ok) throw new Error(encrypted.error);
    env.IMAGES = { get: async () => ({ arrayBuffer: async () => new Uint8Array(encrypted.bytes).buffer }) };
    await expect(createPreRestoreBackupEvidence(env, 'owner', async (_env: any, opts: any) => ({ ok: true, key: opts.recoveryKey, skipped: false, snapshot_sha256: encrypted.sha256 }))).resolves.toMatchObject({ sha256: encrypted.sha256 });
    const args = [payload.app, '1', encrypted.sha256, encrypted.sha256, '1', payload.d1_schema.invoices, '1', 'true', '1', payload.d1_schema.clients, '1', 'true', 'normal', json, '2', '2'];
    const result = spawnSync(binary, args, { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('error');
  });

});
