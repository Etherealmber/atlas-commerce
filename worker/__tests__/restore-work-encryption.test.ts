import { describe, expect, it } from 'vitest';
import { decryptRestoreWork, encryptRestoreWork } from '../routes/backups';

const env = { BACKUP_ENCRYPTION_KEY: 'test-only-key' };
const asBuffer = (bytes: Uint8Array): ArrayBuffer => new Uint8Array(bytes).buffer;

describe('encrypted restore work', () => {
  it('round trips encrypted data, binds it to the job, and rejects tampering', async () => {
    const bytes = await encryptRestoreWork(env, 'job-1', { clients: [{ id: 1, name: 'private-customer' }] }, 'now');
    expect(new TextDecoder().decode(bytes)).not.toContain('private-customer');
    expect(await decryptRestoreWork(env, 'job-1', asBuffer(bytes))).toEqual({ clients: [{ id: 1, name: 'private-customer' }] });
    await expect(decryptRestoreWork(env, 'job-2', asBuffer(bytes))).rejects.toThrow('RESTORE_PAYLOAD_INVALID');
    const changed = bytes.slice(); changed[changed.length - 1] ^= 1;
    await expect(decryptRestoreWork(env, 'job-1', asBuffer(changed))).rejects.toThrow('RESTORE_PAYLOAD_INVALID');
    await expect(decryptRestoreWork({ BACKUP_ENCRYPTION_KEY: 'wrong' }, 'job-1', asBuffer(bytes))).rejects.toThrow('RESTORE_PAYLOAD_INVALID');
  });
  it('rejects plaintext masquerading as an encrypted work object and missing encryption keys', async () => {
    const plain = new TextEncoder().encode(JSON.stringify({ kind: 'restore_work_v1', job_id: 'job-1', tables: { clients: [] } }));
    await expect(decryptRestoreWork(env, 'job-1', asBuffer(plain))).rejects.toThrow('RESTORE_PAYLOAD_INVALID');
    await expect(encryptRestoreWork({}, 'job-1', { clients: [] }, null)).rejects.toThrow('RESTORE_WORK_ENCRYPTION_UNAVAILABLE');
  });
});
