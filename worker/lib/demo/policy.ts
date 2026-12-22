/** Demo sandboxes reset after 15 minutes without demo activity. */
export const DEMO_USERNAME = 'test';
export const DEMO_PASSWORD = 'test';
export const DEMO_IDLE_MINUTES = 15;
export const DEMO_IDLE_MS = DEMO_IDLE_MINUTES * 60 * 1000;
/** Network abuse counters still roll over at the next UTC day. */
export const DEMO_NETWORK_WINDOW_HOURS = 24;
/** Legacy R2 demo uploads may belong to sessions from before the idle-reset rollout. */
export const DEMO_LEGACY_R2_RETENTION_MS = 2 * 60 * 60 * 1000;

/** « 15 minutes », « 1 heure » — for user-facing messages. */
export function demoDurationLabel(minutes: number = DEMO_IDLE_MINUTES): string {
  if (minutes >= 60 && minutes % 60 === 0) {
    const h = minutes / 60;
    return `${h} heure${h > 1 ? 's' : ''}`;
  }
  return `${minutes} minutes`;
}

export interface DemoMeta {
  started_at: number;
  expires_at: number;
  gen: number;
  seeded: boolean;
  wiped?: boolean;
}

export type DemoDecision = { action: 'new' } | { action: 'active' };

/** Resume while the last activity deadline is live; otherwise start a fresh generation now. */
export function decideDemoSession(meta: DemoMeta | null | undefined, now: number): DemoDecision {
  if (!meta || !Number.isFinite(meta.started_at) || !Number.isFinite(meta.expires_at) || now < meta.started_at - 60_000) {
    return { action: 'new' };
  }
  if (now < meta.expires_at && !meta.wiped) return { action: 'active' };
  return { action: 'new' };
}

export function formatWait(ms: number): string {
  const mins = Math.max(1, Math.ceil(ms / 60_000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h && m) return `${h} h ${String(m).padStart(2, '0')}`;
  if (h) return `${h} h`;
  return `${m} min`;
}

export function demoIntroMessage(): string {
  const d = demoDurationLabel();
  return `Mode démo : la base est réinitialisée après ${d} d’inactivité. Vous pouvez démarrer une nouvelle session immédiatement après la remise à zéro, sous réserve des limites quotidiennes par réseau. Les données sont fictives et vos vraies données ne sont jamais touchées.`;
}

/** Demo fixtures may only be seeded in the isolated sandbox. Production and
 * unspecified deployments default off; explicit false always disables. */
export function demoSeedEnabled(env: { APP_ENV?: string; ENVIRONMENT?: string; SEED_DEMO?: string }): boolean {
  const flag = env.SEED_DEMO?.trim().toLowerCase();
  if (flag === 'true' || flag === '1') return true;
  if (flag !== undefined && flag !== '') return false;
  const appEnv = (env.APP_ENV || env.ENVIRONMENT || 'production').trim().toLowerCase();
  return appEnv === 'development' || appEnv === 'test' || appEnv === 'local';
}
