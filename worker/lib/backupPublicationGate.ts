/** A durable, non-expiring single-writer gate for backup publication.
 * An uncertain R2 write must leave the row in place until an operator can
 * establish that no old writer remains. Never clear it merely because it is old. */
export async function ensureBackupPublicationGate(db: D1Database): Promise<void> {
  const result = await db.prepare(`CREATE TABLE IF NOT EXISTS backup_publication_gate (
    slot INTEGER PRIMARY KEY CHECK(slot = 1), token TEXT NOT NULL, started_at TEXT NOT NULL
  )`).run();
  if ((result as { success?: boolean })?.success === false) throw new Error('BACKUP_PUBLICATION_GATE_UNAVAILABLE');
}

export async function acquireBackupPublicationGate(db: D1Database, token: string): Promise<void> {
  await ensureBackupPublicationGate(db);
  try {
    const result = await db.prepare('INSERT INTO backup_publication_gate(slot, token, started_at) VALUES(1, ?, ?)').bind(token, new Date().toISOString()).run();
    if ((result as { success?: boolean })?.success === false) throw new Error('unavailable');
  } catch { throw new Error('BACKUP_PUBLICATION_GATE_BUSY_OR_UNCERTAIN'); }
}

export async function releaseBackupPublicationGate(db: D1Database, token: string): Promise<void> {
  const result = await db.prepare('DELETE FROM backup_publication_gate WHERE slot = 1 AND token = ?').bind(token).run();
  if ((result as { success?: boolean })?.success === false || Number(result?.meta?.changes) !== 1) throw new Error('BACKUP_PUBLICATION_GATE_UNCERTAIN');
}
