import { describe, expect, it, vi } from 'vitest';
import { createPreRestoreBackupEvidence, encryptBackupBody } from '../routes/backups';

describe('backup evidence live digest shadow', () => {
  it('leaves evidence acceptance unchanged and never logs the snapshot or digest', async () => {
    const snapshot = { version: 2, app: 'atlas-commerce', tables: { invoices: [{ id: 1, customer: 'private-customer-marker' }] }, d1_schema: { invoices: 'CREATE TABLE invoices(id INTEGER, customer TEXT)' }, d1_typed: { invoices: { columns: ['id', 'customer'], rows: [[['integer', '1'], ['text', '61']]] } } };
    const env: any = { BACKUP_ENCRYPTION_KEY: 'only-for-test', RUST_SHADOW_ENABLED: 'true', RUST_SHADOW_SAMPLE_RATE: '1' };
    const encrypted = await encryptBackupBody(env, JSON.stringify(snapshot));
    if (!encrypted.ok) throw Error('fixture encryption failed');
    env.IMAGES = { get: async () => ({ arrayBuffer: async () => new Uint8Array(encrypted.bytes).buffer }) };
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const run = (digest: string) => createPreRestoreBackupEvidence(env, 'private-owner', async (_env: any, options: any) => ({ ok: true, key: options.recoveryKey, skipped: false, snapshot_sha256: digest }));
      await expect(run(encrypted.sha256)).resolves.toMatchObject({ sha256: encrypted.sha256 });
      await expect(run('0'.repeat(64))).rejects.toThrow('PRE_RESTORE_BACKUP_FAILED');
      const logs = log.mock.calls.filter(call => call[0] === '[rust-shadow]' && (call[1] as any).check === 'snapshot_digest_equality');
      expect(logs).toHaveLength(2);
      for (const item of logs) expect((item[1] as any).code).toMatch(process.env.ATLAS_REQUIRE_WASM === '1' ? /^MATCH$/ : /^(MATCH|CANDIDATE_ERROR)$/);
      expect(JSON.stringify(logs)).not.toContain(encrypted.sha256);
      expect(JSON.stringify(logs)).not.toContain('private');
    } finally { log.mockRestore(); }
  });
  it('guards v2 safety evidence without changing success, failure, or legacy fallback', async () => {
    const snapshot = { version: 2, app: 'atlas-commerce', tables: { invoices: [{ id: 1, customer: 'private-customer' }] }, d1_schema: { invoices: 'CREATE TABLE invoices(id INTEGER, customer TEXT)' }, d1_typed: { invoices: { columns: ['id', 'customer'], rows: [[['integer', '1'], ['text', '61']]] } } };
    const env: any = { BACKUP_ENCRYPTION_KEY: 'only-for-test', RUST_BACKUP_GUARDED_ENABLED: 'true' };
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const version of [2, 1]) {
        const encrypted = await encryptBackupBody(env, JSON.stringify({ ...snapshot, version }));
        if (!encrypted.ok) throw Error('fixture encryption failed');
        env.IMAGES = { get: async () => ({ arrayBuffer: async () => new Uint8Array(encrypted.bytes).buffer }) };
        const run = (digest: string) => createPreRestoreBackupEvidence(env, 'private-owner', async (_env: any, options: any) => ({ ok: true, key: options.recoveryKey, skipped: false, snapshot_sha256: digest }));
        await expect(run(encrypted.sha256)).resolves.toMatchObject({ sha256: encrypted.sha256 });
        await expect(run('0'.repeat(64))).rejects.toThrow('PRE_RESTORE_BACKUP_FAILED');
      }
      const entries = log.mock.calls.filter(call => call[0] === '[rust-guard]');
      expect(entries).toHaveLength(2); // non-v2 never invokes the guard
      for (const entry of entries) expect((entry[1] as any).code).toMatch(process.env.ATLAS_REQUIRE_WASM === '1' ? /^MATCH$/ : /^(MATCH|FALLBACK)$/);
      expect(JSON.stringify(entries)).not.toContain('private');
    } finally { log.mockRestore(); }
  });

});
