import type { Env } from '../env';

/** Deployment-wide daily character budget shared across accounts (UTF-16 units). */
export const SPEECH_DAILY_CHARS = 6000;
const KEY = 'agent_speech_usage_v1';

export type SpeechUsage = { day: string; byUser: Record<string, number> };
const today = () => new Date().toISOString().slice(0, 10);

export async function readSpeechUsage(db: D1Database): Promise<SpeechUsage> {
  const row = await db.prepare('SELECT value FROM app_config WHERE key = ?').bind(KEY).first() as { value?: string } | null;
  if (!row) return { day: today(), byUser: {} };
  let parsed: any;
  try { parsed = JSON.parse(String(row.value)); } catch { throw new Error('Invalid speech usage'); }
  const day = parsed?.day === today() ? parsed.day : today();
  const byUser: Record<string, number> = {};
  if (day === parsed?.day && parsed?.byUser && typeof parsed.byUser === 'object') {
    for (const [name, chars] of Object.entries(parsed.byUser as Record<string, unknown>)) {
      const n = Number(chars);
      if (typeof name === 'string' && name.length <= 120 && Number.isFinite(n) && n >= 0) byUser[name] = Math.floor(n);
    }
  }
  return { day, byUser };
}

/** Reserve characters before calling the provider, with compare-and-swap so parallel requests cannot overspend. */
export async function reserveSpeechChars(env: Env, username: string, chars: number): Promise<boolean> {
  const db = env.DB;
  const amount = Math.floor(chars);
  if (!db || !Number.isFinite(amount) || amount <= 0 || amount > SPEECH_DAILY_CHARS) return false;
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await db.prepare('SELECT value FROM app_config WHERE key = ?').bind(KEY).first() as { value?: string } | null;
    const usage = await readSpeechUsage(db);
    const total = Object.values(usage.byUser).reduce((sum, n) => sum + n, 0);
    if (total + amount > SPEECH_DAILY_CHARS) return false;
    usage.byUser[username] = (usage.byUser[username] || 0) + amount;
    const serialized = JSON.stringify(usage);
    if (row?.value === serialized) return true;
    const result = row
      ? await db.prepare("UPDATE app_config SET value = ?, updated_at = datetime('now') WHERE key = ? AND value = ?").bind(serialized, KEY, row.value).run()
      : await db.prepare("INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO NOTHING").bind(KEY, serialized).run();
    if (Number((result as any)?.meta?.changes ?? (result as any)?.changes ?? 0) === 1) return true;
  }
  return false;
}

/** Refund reserved characters when nothing was charged upstream. */
export async function releaseSpeechChars(env: Env, username: string, chars: number): Promise<void> {
  const db = env.DB;
  if (!db || chars <= 0) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await db.prepare('SELECT value FROM app_config WHERE key = ?').bind(KEY).first() as { value?: string } | null;
    const usage = await readSpeechUsage(db);
    usage.byUser[username] = Math.max(0, (usage.byUser[username] || 0) - Math.floor(chars));
    const serialized = JSON.stringify(usage);
    if (row?.value === serialized) return;
    const result = row
      ? await db.prepare("UPDATE app_config SET value = ?, updated_at = datetime('now') WHERE key = ? AND value = ?").bind(serialized, KEY, row.value).run()
      : await db.prepare("INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO NOTHING").bind(KEY, serialized).run();
    if (Number((result as any)?.meta?.changes ?? (result as any)?.changes ?? 0) === 1) return;
  }
}
