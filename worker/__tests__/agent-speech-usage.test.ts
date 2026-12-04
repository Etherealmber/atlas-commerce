import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSpeechUsage, releaseSpeechChars, reserveSpeechChars } from '../lib/agentSpeechUsage';

function memoryDb(initial: string | null = null) {
  let value = initial;
  let beforeWrite: (() => void) | undefined;
  const db = {
    prepare(sql: string) {
      let args: any[] = [];
      return {
        bind(...input: any[]) { args = input; return this; },
        async first() { return value === null ? null : { value }; },
        async run() {
          if (beforeWrite) { const next = beforeWrite; beforeWrite = undefined; next(); }
          if (sql.startsWith('INSERT')) {
            if (value !== null) return { meta: { changes: 0 } };
            value = args[1]; return { meta: { changes: 1 } };
          }
          if (value !== args[2]) return { meta: { changes: 0 } };
          value = args[0]; return { meta: { changes: 1 } };
        },
      };
    },
  };
  return { db: db as unknown as D1Database, set: (v: string) => { value = v; }, get: () => value, race: (fn: () => void) => { beforeWrite = fn; } };
}

afterEach(() => vi.useRealTimers());
describe('shared speech usage reservations', () => {
  it('retries a concurrent change from the same snapshot and never reports a phantom reservation', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
    const m = memoryDb(JSON.stringify({ day: '2026-12-01', byUser: { a: 200 } }));
    m.race(() => m.set(JSON.stringify({ day: '2026-12-01', byUser: { a: 100 } })));
    expect(await reserveSpeechChars({ DB: m.db } as any, 'a', 100)).toMatchObject({ ok: true });
    expect((await readSpeechUsage(m.db)).byUser.a).toBe(200);
  });
  it('does not refund a previous day into a new day', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-01T23:59:59Z'));
    const m = memoryDb(); const env = { DB: m.db } as any;
    const old = await reserveSpeechChars(env, 'a', 100); expect(old.ok).toBe(true);
    vi.setSystemTime(new Date('2026-12-02T00:00:01Z'));
    expect((await reserveSpeechChars(env, 'a', 250)).ok).toBe(true);
    if (old.ok) await releaseSpeechChars(env, 'a', 100, old.day);
    expect((await readSpeechUsage(m.db)).byUser.a).toBe(250);
  });
  it('enforces shared minute and day limits and keeps request counts on refund', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    const m = memoryDb(); const env = { DB: m.db } as any;
    for (let i = 0; i < 6; i++) { const r = await reserveSpeechChars(env, 'a', 1); expect(r.ok).toBe(true); if (r.ok) await releaseSpeechChars(env, 'a', 1, r.day); }
    expect(await reserveSpeechChars(env, 'a', 1)).toMatchObject({ ok: false, reason: 'rate' });
    for (let i = 6; i < 40; i++) { vi.advanceTimersByTime(60_000); expect((await reserveSpeechChars(env, 'a', 1)).ok).toBe(true); }
    vi.advanceTimersByTime(60_000);
    expect(await reserveSpeechChars(env, 'a', 1)).toMatchObject({ ok: false, reason: 'rate' });
    expect((await reserveSpeechChars(env, 'b', 5966)).ok).toBe(true);
    expect(await reserveSpeechChars(env, 'c', 1)).toMatchObject({ ok: false, reason: 'quota' });
  });
});
