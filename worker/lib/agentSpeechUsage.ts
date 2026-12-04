import type { Env } from '../env';

/** Shared daily character budget and request caps, updated together in D1. */
export const SPEECH_DAILY_CHARS = 6000;
const KEY = 'agent_speech_usage_v1';
type RequestCount = { minute: number; minuteCount: number; dayCount: number };
export type SpeechUsage = { day: string; byUser: Record<string, number>; requests: Record<string, RequestCount> };
export type SpeechReservation = { ok: true; day: string } | { ok: false; reason: 'quota' | 'rate' | 'unavailable'; retryAfter?: number };
const today = () => new Date().toISOString().slice(0, 10);

/** Parse exactly the row used as the CAS precondition; never read it twice. */
function parseUsage(raw: string | undefined, day: string): SpeechUsage {
  const empty = (): SpeechUsage => ({ day, byUser: Object.create(null), requests: Object.create(null) });
  if (raw === undefined) return empty();
  let parsed: any;
  try { parsed = JSON.parse(raw); } catch { throw new Error('Invalid speech usage'); }
  if (!parsed || typeof parsed !== 'object') throw new Error('Invalid speech usage');
  const usage = empty();
  if (parsed.day !== day) return usage;
  if (parsed.byUser && typeof parsed.byUser === 'object') {
    for (const [name, value] of Object.entries(parsed.byUser as Record<string, unknown>)) {
      const n = Number(value);
      if (name.length <= 120 && Number.isFinite(n) && n >= 0) usage.byUser[name] = Math.floor(n);
    }
  }
  if (parsed.requests && typeof parsed.requests === 'object') {
    for (const [name, value] of Object.entries(parsed.requests as Record<string, any>)) {
      if (name.length <= 120 && value && Number.isSafeInteger(value.minute) && Number.isSafeInteger(value.minuteCount) && value.minuteCount >= 0 && Number.isSafeInteger(value.dayCount) && value.dayCount >= 0) {
        usage.requests[name] = { minute: value.minute, minuteCount: value.minuteCount, dayCount: value.dayCount };
      }
    }
  }
  return usage;
}

export async function readSpeechUsage(db: D1Database): Promise<SpeechUsage> {
  const row = await db.prepare('SELECT value FROM app_config WHERE key = ?').bind(KEY).first() as { value?: string } | null;
  return parseUsage(row ? String(row.value) : undefined, today());
}

async function writeUsage(db: D1Database, row: { value?: string } | null, usage: SpeechUsage): Promise<boolean> {
  const serialized = JSON.stringify(usage);
  const result = row
    ? await db.prepare("UPDATE app_config SET value = ?, updated_at = datetime('now') WHERE key = ? AND value = ?").bind(serialized, KEY, row.value).run()
    : await db.prepare("INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO NOTHING").bind(KEY, serialized).run();
  return Number((result as any)?.meta?.changes ?? (result as any)?.changes ?? 0) === 1;
}

/** Reserve both request capacity and characters atomically across Worker isolates. */
export async function reserveSpeechChars(env: Env, username: string, chars: number): Promise<SpeechReservation> {
  const db = env.DB;
  const amount = Math.floor(chars);
  if (!db || !username || username.length > 120 || !Number.isFinite(amount) || amount <= 0 || amount > SPEECH_DAILY_CHARS) return { ok: false, reason: 'quota' };
  try {
    for (let attempt = 0; attempt < 10; attempt++) {
      const day = today();
      const minute = Math.floor(Date.now() / 60000);
      const row = await db.prepare('SELECT value FROM app_config WHERE key = ?').bind(KEY).first() as { value?: string } | null;
      const usage = parseUsage(row ? String(row.value) : undefined, day);
      const count = usage.requests[username] || { minute, minuteCount: 0, dayCount: 0 };
      if (count.minute !== minute) { count.minute = minute; count.minuteCount = 0; }
      if (count.minuteCount >= 6) return { ok: false, reason: 'rate', retryAfter: 60 - Math.floor(Date.now() / 1000) % 60 };
      if (count.dayCount >= 40) return { ok: false, reason: 'rate', retryAfter: 3600 };
      const total = Object.values(usage.byUser).reduce((sum, n) => sum + n, 0);
      if (total + amount > SPEECH_DAILY_CHARS) return { ok: false, reason: 'quota' };
      usage.byUser[username] = (usage.byUser[username] || 0) + amount;
      usage.requests[username] = { minute, minuteCount: count.minuteCount + 1, dayCount: count.dayCount + 1 };
      if (await writeUsage(db, row, usage)) return { ok: true, day };
    }
  } catch { return { ok: false, reason: 'unavailable' }; }
  return { ok: false, reason: 'unavailable' };
}

/** A refund is scoped to the reservation's day, never a new day's budget. */
export async function releaseSpeechChars(env: Env, username: string, chars: number, day: string): Promise<void> {
  const db = env.DB;
  if (!db || chars <= 0) return;
  for (let attempt = 0; attempt < 10; attempt++) {
    const row = await db.prepare('SELECT value FROM app_config WHERE key = ?').bind(KEY).first() as { value?: string } | null;
    if (!row) return;
    // Do not roll the ledger back to the prior day, even around midnight.
    const actualDay = today();
    if (day !== actualDay) return;
    const usage = parseUsage(String(row.value), actualDay);
    if (usage.day !== day) return;
    usage.byUser[username] = Math.max(0, (usage.byUser[username] || 0) - Math.floor(chars));
    if (await writeUsage(db, row, usage)) return;
  }
  throw new Error('Speech refund contention');
}
