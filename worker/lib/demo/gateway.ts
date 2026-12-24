/**
 * Demo gateway — runs in front of the Hono app (worker/index.ts `fetch`).
 *
 *  • POST /api/auth/login with « test / test » → opens (or resumes) the
 *    caller's sandbox and runs the normal login handler against it. The
 *    returned token is wrapped: `atlasdemo.<fp>.<gen>.<exp>.<sig>~<token>`.
 *  • Any request carrying a wrapped token (Authorization header or ?token=)
 *    is unwrapped and served by the same app with the sandbox environment.
 *  • GET /api/demo/config tells the login page whether to highlight the demo.
 *
 * Works for the web app, the mobile web app (/m) and the Android app, which
 * all log in through /api/auth/login and treat the token as opaque.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { measureRivetCall } from '../requestTimings';
import type { Env } from '../../env';
import { runInDataScope } from '../dataScope';
import { DemoD1, type DemoTransport } from './demoD1';
import { buildDemoEnv } from './demoEnv';
import {
  DEMO_PASSWORD,
  DEMO_IDLE_MINUTES,
  DEMO_NETWORK_WINDOW_HOURS,
  decideDemoSession,
  demoSeedEnabled,
  DEMO_USERNAME,
  demoIntroMessage,
} from './policy';
import { seedDemoData } from './seed';
import { createDemoRivetClient, demoHubActor, type DemoHubActor, type DemoRivetClient, type DemoRivetClientFactory } from './rivet';
import { createDurableDemoClient } from './durableFallback';
import { rivetConfig } from '../rivetConfig';

export const DEMO_TOKEN_PREFIX = 'atlasdemo.';
const MAX_NEW_SANDBOXES_PER_IP_PER_DAY = 8;
const MAX_DEMO_LOGINS_PER_IP_PER_DAY = 120;
// Four attempts per Worker request (three bounded backoff waits). The client
// keeps its own longer loop across requests while the welcome screen is shown.
const DEMO_ACTOR_RETRY_DELAYS_MS = [200, 500, 1000] as const;
// Must outlive the whole client retry loop during a slow Rivet cold start.
const DEMO_RETRY_TOKEN_TTL_MS = 120_000;
// Bound one Rivet login attempt before falling back to the Durable Object.
const DEMO_RIVET_ATTEMPT_TIMEOUT_MS = 6_000;
const ACTOR_TRANSIENT_FAILURE_RE = /actor stopped before accepting|scaling down|scaled to zero|ran out of capacity|no available|not ready|starting|stopping|destroying|destroyed|overloaded|restarting|migrating|handoff|waking|cold[- ]?start|timed? ?out|temporarily unavailable|service unavailable|unavailable|503|socket|network|fetch failed|econnrefused|econnreset/i;

type AppFetch = (req: Request, env: Env, ctx: ExecutionContext) => Response | Promise<Response>;
type TurnstileCheck = (env: Env, token: string, ip: string, native: boolean) => Promise<{ ok: boolean; error?: string }>;

interface DemoClaims {
  fp: string;
  gen: number;
  /** Signed login-time deadline snapshot; the actor's generation-fenced idle deadline is authoritative. */
  exp: number;
  /** Set when login fell back to the Durable Object; keeps later requests on that sandbox. */
  backend?: 'do';
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extraHeaders },
  });
}

function failureReason(value: unknown): string {
  if (typeof value === 'string') return value.slice(0, 240);
  if (value instanceof Error) return String(value.message || value.name || 'Error').slice(0, 240);
  if (value && typeof value === 'object') {
    const record = value as { message?: unknown; error?: unknown; code?: unknown; name?: unknown; cause?: unknown; status?: unknown; statusCode?: unknown };
    for (const key of ['error', 'message', 'code', 'name'] as const) {
      if (typeof record[key] === 'string' && record[key]) return String(record[key]).slice(0, 240);
    }
    if (record.status != null || record.statusCode != null) return `HTTP ${record.status ?? record.statusCode}`;
    if (record.cause) return failureReason(record.cause);
    try { return JSON.stringify(value).slice(0, 240); } catch { return 'unprintable error'; }
  }
  return String(value).slice(0, 240);
}

/** Log only a bounded reason; redact configured secrets and bearer values. */
function safeFailureReason(env: Env | null | undefined, value: unknown): string {
  let reason = failureReason(value);
  for (const secret of [env?.RIVET_TOKEN, env?.JWT_SECRET, env?.ADMIN_PASSWORD]) {
    const text = typeof secret === 'string' ? secret.trim() : '';
    if (text.length >= 4) reason = reason.split(text).join('[redacted]');
  }
  return reason.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]').slice(0, 240);
}

function logDemoActorFailure(
  env: Env | null | undefined,
  details: { stage: string; attempt: number; maxAttempts: number; transient: boolean; reason: string; delayMs?: number },
): void {
  console.error('demo_actor_retry', {
    stage: details.stage,
    attempt: details.attempt,
    max_attempts: details.maxAttempts,
    transient: details.transient,
    delay_ms: details.delayMs ?? null,
    reason: safeFailureReason(env, details.reason),
  });
}

function isTransientActorFailure(value: unknown): boolean {
  let current: unknown = value;
  for (let depth = 0; depth < 6 && current != null; depth++) {
    if (typeof current === 'string') {
      if (ACTOR_TRANSIENT_FAILURE_RE.test(current)) return true;
      break;
    }
    if (typeof current !== 'object') break;
    const record = current as { message?: unknown; error?: unknown; code?: unknown; name?: unknown; cause?: unknown; status?: unknown; statusCode?: unknown };
    if ([record.message, record.error, record.code, record.name].some(message => typeof message === 'string' && ACTOR_TRANSIENT_FAILURE_RE.test(message))) return true;
    if (Number(record.status) === 503 || Number(record.statusCode) === 503) return true;
    current = record.cause;
  }
  return false;
}

/** Rivet can stop, scale down, or cold-start an actor between routing and
 * dispatch. Retry only transient failures with bounded backoff, and send a
 * lightweight health ping before the next attempt to wake the actor. The
 * backoff wait stays outside the timed RPC so rivetMs never includes sleep. */
async function retryDemoActorCall<T>(
  operation: () => Promise<T>,
  wake?: () => Promise<unknown>,
  context: { stage?: string; env?: Env } = {},
): Promise<T> {
  const stage = context.stage || 'demo-actor';
  const maxAttempts = DEMO_ACTOR_RETRY_DELAYS_MS.length + 1;
  for (let retry = 0; ; retry++) {
    let outcome: T | undefined;
    let caught: unknown;
    let threw = false;
    try {
      outcome = await operation();
      if (!isTransientActorFailure(outcome)) return outcome;
      if (retry >= maxAttempts - 1) {
        logDemoActorFailure(context.env, { stage, attempt: retry + 1, maxAttempts, transient: true, reason: failureReason(outcome) });
        return outcome;
      }
    } catch (error) {
      caught = error;
      threw = true;
      if (!isTransientActorFailure(error) || retry >= maxAttempts - 1) {
        logDemoActorFailure(context.env, { stage, attempt: retry + 1, maxAttempts, transient: isTransientActorFailure(error), reason: failureReason(error) });
        throw error;
      }
    }
    const delayMs = DEMO_ACTOR_RETRY_DELAYS_MS[retry];
    logDemoActorFailure(context.env, {
      stage,
      attempt: retry + 1,
      maxAttempts,
      transient: true,
      delayMs,
      reason: failureReason(threw ? caught : outcome),
    });
    if (wake) {
      try { await wake(); } catch (wakeError) {
        logDemoActorFailure(context.env, { stage: `${stage}:wake`, attempt: retry + 1, maxAttempts, transient: true, reason: failureReason(wakeError) });
      }
    }
    await new Promise(resolve => setTimeout(resolve, delayMs));
  }
}

/** Measure each concrete Actor RPC separately from the retry backoff between calls. */
function actorCallWithRetry<T>(actor: DemoHubActor, call: () => Promise<T>, stage = 'demo-actor'): Promise<T> {
  return retryDemoActorCall(
    () => measureRivetCall(call),
    () => measureRivetCall(() => actor.health()),
    { stage },
  );
}

async function warmingJson(env: Env, ip: string, fp: string): Promise<Response> {
  const exp = Date.now() + DEMO_RETRY_TOKEN_TTL_MS;
  const body = `${exp}|${ip}|${fp}`;
  const sig = (await hmacHex(gatewaySecret(env), `demo-retry|${body}`)).slice(0, 32);
  return json({
    success: false,
    code: 'DEMO_UNAVAILABLE',
    retryable: true,
    retry_token: `${exp}.${sig}`,
    error: 'Le mode démo se prépare. Nouvelle tentative en cours…',
  }, 503, { 'Retry-After': '1' });
}

async function verifyDemoRetryToken(env: Env, token: string, ip: string, fp: string): Promise<boolean> {
  const m = /^(\d{13})\.([a-f0-9]{32})$/.exec(String(token || ''));
  if (!m) return false;
  const exp = Number(m[1]);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const expected = (await hmacHex(gatewaySecret(env), `demo-retry|${exp}|${ip}|${fp}`)).slice(0, 32);
  return constantTimeEqual(m[2], expected);
}

function nextUtcDay(now = new Date()): number {
  const next = new Date(now); next.setUTCHours(24, 0, 0, 0); return next.getTime();
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

function gatewaySecret(env: Env): string {
  return `atlas-demo-gw|${env.JWT_SECRET || env.ADMIN_PASSWORD || 'local-dev'}`;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function wrapDemoToken(env: Env, claims: DemoClaims, inner: string): Promise<string> {
  const backendTag = claims.backend === 'do' ? '.do' : '';
  const body = `${claims.fp}.${claims.gen}.${claims.exp}${backendTag}`;
  const sig = (await hmacHex(gatewaySecret(env), body)).slice(0, 40);
  return `${DEMO_TOKEN_PREFIX}${claims.fp}.${claims.gen}.${claims.exp}.${sig}${backendTag}~${inner}`;
}

export async function unwrapDemoToken(env: Env, token: string): Promise<{ claims: DemoClaims; inner: string } | null> {
  if (!token.startsWith(DEMO_TOKEN_PREFIX)) return null;
  const tilde = token.indexOf('~');
  if (tilde < 0) return null;
  const head = token.slice(DEMO_TOKEN_PREFIX.length, tilde);
  const inner = token.slice(tilde + 1);
  const m = /^([a-f0-9]{16,64})\.(\d{1,9})\.(\d{10,15})\.([a-f0-9]{40})(?:\.(do))?$/.exec(head);
  if (!m || !inner) return null;
  const [, fp, gen, exp, sig, backendTag] = m;
  const backend = backendTag === 'do' ? 'do' : undefined;
  const expected = (await hmacHex(gatewaySecret(env), `${fp}.${gen}.${exp}${backend ? `.${backend}` : ''}`)).slice(0, 40);
  if (!constantTimeEqual(sig, expected)) return null;
  return { claims: { fp, gen: Number(gen), exp: Number(exp), ...(backend ? { backend } : {}) }, inner };
}

/** Localhost, LAN, sandbox previews and non-production environments. */
/** Loopback or private-LAN host: a developer machine, never a public deployment. */
export function isDevMachineHost(url: URL): boolean {
  const h = url.hostname.toLowerCase();
  return (
    h === 'localhost' || h === '0.0.0.0' || h === '[::1]' || h === '::1' ||
    h.endsWith('.localhost') || h.startsWith('127.') || h.startsWith('10.') ||
    h.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  );
}

export function isLocalOrPreview(url: URL, env: Env): boolean {
  const h = url.hostname.toLowerCase();
  if (env.ENVIRONMENT && env.ENVIRONMENT !== 'production') return true;
  return (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h === '[::1]' ||
    h === '::1' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.startsWith('127.') ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    h.startsWith('169.254.') ||
    h.endsWith('.e2b.app') ||
    h.endsWith('.workers.dev')
  );
}

type DemoRequestScope = { actor: DemoHubActor; gen: number; expiresAt?: number };
const requestActor = new AsyncLocalStorage<DemoRequestScope>();
const transport: DemoTransport = async (op, payload) => {
  const scope = requestActor.getStore();
  if (!scope) return { ok: false, error: 'Sandbox indisponible (contexte de requête manquant)' };
  const response = await actorCallWithRetry(scope.actor, () => op === 'query'
    ? scope.actor.query({ generation: scope.gen, statement: payload })
    : op === 'batch'
      ? scope.actor.batch({ generation: scope.gen, ...(payload as { statements: unknown[] }) })
      : scope.actor.exec({ generation: scope.gen, ...(payload as { sql: string }) }), `demo-${op}`);

  const expiresAt = Number(response?.expires_at);
  if (Number.isFinite(expiresAt) && expiresAt > 0) scope.expiresAt = Math.max(scope.expiresAt || 0, expiresAt);
  return response;
};

async function withSandboxActor<T>(client: DemoRivetClient, claims: DemoClaims, fn: () => T | Promise<T>): Promise<{ value: T; scope: DemoRequestScope } | null> {
  const scope: DemoRequestScope = { actor: demoHubActor(client, `demo:${claims.fp}`), gen: claims.gen };
  return { value: await requestActor.run(scope, fn), scope };
}

const demoDbs = new Map<string, DemoD1>();

function demoDbFor(client: DemoRivetClient | null, claims: DemoClaims): DemoD1 | null {
  if (!client) return null;
  const key = `${claims.fp}:${claims.gen}`;
  const hit = demoDbs.get(key);
  if (hit) return hit;
  const db = new DemoD1(transport, key);
  demoDbs.set(key, db);
  if (demoDbs.size > 64) {
    const first = demoDbs.keys().next().value;
    if (first) demoDbs.delete(first);
  }
  return db;
}

function clientIp(req: Request): string {
  return (req.headers.get('CF-Connecting-IP') || req.headers.get('X-Forwarded-For')?.split(',')[0] || 'unknown').trim();
}

async function fingerprintHash(req: Request, body: Record<string, unknown>): Promise<string> {
  const fp = String(body.fingerprint || req.headers.get('X-Device-Fingerprint') || '').trim();
  const stable = fp && fp !== 'none' ? `fp:${fp.slice(0, 128)}` : `ipua:${clientIp(req)}|${(req.headers.get('User-Agent') || '').slice(0, 200)}`;
  return (await sha256Hex(`atlas-demo-fingerprint|${stable}`)).slice(0, 32);
}

function demoInfo(meta: { started_at: number; expires_at: number }, state: string) {
  return {
    active: true,
    state,
    minutes: DEMO_IDLE_MINUTES,
    idle_minutes: DEMO_IDLE_MINUTES,
    // Kept for older clients; the 24-hour window is the IP abuse-counter reset,
    // not a per-device cooldown.
    window_hours: DEMO_NETWORK_WINDOW_HOURS,
    started_at: meta.started_at,
    expires_at: meta.expires_at,
    message: demoIntroMessage(),
  };
}

function withDemoExpiryHeader(response: Response, expiresAt?: number): Response {
  if (!Number.isFinite(expiresAt) || !expiresAt) return response;
  const headers = new Headers(response.headers);
  headers.set('X-Atlas-Demo-Expires-At', String(expiresAt));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function runInSandbox(app: AppFetch, env: Env, ctx: ExecutionContext, claims: DemoClaims, req: Request, client: DemoRivetClient | null): Promise<Response> {
  const db = client ? demoDbFor(client, claims) : null;
  if (!db || !client) return json({ success: false, code: 'DEMO_UNAVAILABLE', error: 'Le mode démo est indisponible sur ce déploiement.' }, 503);
  const sandboxKey = `${claims.fp}:${claims.gen}`;
  const path = new URL(req.url).pathname;
  const actor = demoHubActor(client, `demo:${claims.fp}`);
  // Do not spend the shared demo-AI budget or invoke an external model for an
  // idle-expired sandbox. Ordinary API traffic is checked by its D1 operation.
  if (req.method === 'POST' && (path === '/api/assist/chat' || path === '/api/assist/chat/stream')) {
    const status = await actorCallWithRetry(actor, () => actor.status(), 'assist-status');
    if (status?.ok !== true || !status.meta) return json({ success: false, code: 'DEMO_UNAVAILABLE', error: 'Le mode démo est temporairement indisponible.' }, 503);
    if (Number(status.meta.gen) !== claims.gen || status.meta.wiped || Date.now() >= Number(status.meta.expires_at)) return expiredResponse();
  }
  const demoEnv = await buildDemoEnv(env, db as unknown as D1Database, sandboxKey);
  const aiGate = await configureDemoAi(env, demoEnv, sandboxKey, req, () => client as DemoRivetClient);
  if (aiGate) return aiGate;
  const pending = await withSandboxActor(client, claims, () => runInDataScope(`demo:${sandboxKey}`, async () => {
    try {
      return await app(req, demoEnv, ctx);
    } catch (e) {
      if ((e as any)?.code === 'DEMO_EXPIRED') return expiredResponse();
      throw e;
    }
  }));
  if (!pending) return json({ success: false, code: 'DEMO_UNAVAILABLE', error: 'Le mode démo est indisponible.' }, 503);
  return rewrapTokens(env, claims, withDemoExpiryHeader(await pending.value, pending.scope.expiresAt));
}

/** Inject only the dedicated demo credential on assistant routes, with a
 * fail-closed request budget before invoking the provider. */
export async function configureDemoAi(env: Env, demoEnv: Env, sandboxKey: string, req: Request, createClientFactory?: DemoRivetClientFactory): Promise<Response | null> {
  const path = new URL(req.url).pathname;
  const demoGroq = String(env.DEMO_GROQ_API_KEY || env.GROQ_API_KEY || '').trim();
  const chat = req.method === 'POST' && (path === '/api/assist/chat' || path === '/api/assist/chat/stream');
  const status = req.method === 'GET' && (path === '/api/assist/status' || path === '/api/settings/assist-provider');
  if (demoGroq && (chat || status)) {
    if (chat) {
      // Count requests before any provider call, including failures. Both limits
      // are shared durable counters; do not rely on the demo owner's unlimited quota.
      try {
        const client = createDemoRivetClient(env, createClientFactory);
        if (!client) throw new Error('RIVET_UNAVAILABLE');
        for (const [name, max] of [[`demo-ai-session:${sandboxKey}`, 5], ['demo-ai-global', 20]] as const) {
          if ((await actorCallWithRetry(demoHubActor(client, name), () => demoHubActor(client, name).ipQuota({ max })))?.ok !== true) {
            const lang = (req.headers.get('Accept-Language') || '').toLowerCase();
            const error = lang.startsWith('ar') ? 'بلغت النسخة التجريبية حد استخدام Atlas Agent. استضف خادمك الخاص أو حاول مجددًا بعد منتصف الليل بالتوقيت العالمي.' : lang.startsWith('en') ? 'The demo Atlas Agent limit has been reached. Self-host your own server or try again after midnight UTC.' : 'La limite de l’Agent en démo est atteinte. Hébergez votre propre serveur ou réessayez après minuit UTC.';
            const resetAt = new Date(); resetAt.setUTCHours(24, 0, 0, 0);
            return json({ success: false, code: 'DEMO_AI_QUOTA', error, resets_at: resetAt.toISOString() }, 429);
          }
        }
      } catch {
        return json({ success: false, code: 'DEMO_AI_UNAVAILABLE', error: 'Demo AI is temporarily unavailable.' }, 503);
      }
    }
    demoEnv.GROQ_API_KEY = demoGroq;
  }
  return null;
}

/**
 * Session refreshes (/auth/me, role refresh…) hand out new tokens: wrap them
 * again so the client keeps talking to its sandbox.
 */
export async function rewrapTokens(env: Env, claims: DemoClaims, res: Response): Promise<Response> {
  const type = res.headers.get('Content-Type') || '';
  if (!type.includes('application/json') || res.status === 101) return res;
  const text = await res.text();
  let body: any;
  try { body = JSON.parse(text); } catch { return new Response(text, res); }
  let changed = false;
  const patch = async (obj: any) => {
    if (obj && typeof obj === 'object' && typeof obj.token === 'string' && obj.token && !obj.token.startsWith(DEMO_TOKEN_PREFIX) && !obj.token.includes('.')) {
      obj.token = await wrapDemoToken(env, claims, obj.token);
      changed = true;
    }
  };
  await patch(body);
  await patch(body?.data);
  // Report / print link tickets (`?rt=`): opened later in a new tab without any
  // Authorization header, so they must carry the sandbox claims themselves —
  // otherwise the real deployment refuses them (INVALID_TICKET).
  const rt = body?.data?.rt;
  if (typeof rt === 'string' && rt && !rt.startsWith(DEMO_TOKEN_PREFIX)) {
    body.data.rt = await wrapDemoToken(env, claims, rt);
    changed = true;
  }
  const headers = new Headers(res.headers);
  headers.delete('Content-Length');
  return new Response(changed ? JSON.stringify(body) : text, { status: res.status, statusText: res.statusText, headers });
}

/**
 * Actions that need the real deployment's infrastructure (encrypted R2
 * backups / restores). The sandbox has neither the keys nor its own bucket, so
 * answer with a clear demo message instead of a technical secrets error.
 */
const DEMO_OFF_LIMITS: { method: string; re: RegExp }[] = [
  { method: 'POST', re: /^\/api\/admin\/backup-now$/ },
  { method: 'POST', re: /^\/api\/admin\/backups\/restore$/ },
];

export function demoOffLimitsResponse(pathname: string, method: string): Response | null {
  const m = method.toUpperCase();
  if (m === 'POST' && pathname === '/api/admin/users') {
    return json({ success: false, code: 'DEMO_DISABLED', error: 'La création d’utilisateurs est indisponible en mode démo.' }, 403);
  }
  if (!DEMO_OFF_LIMITS.some((r) => r.method === m && r.re.test(pathname))) return null;
  return json({
    success: false,
    code: 'DEMO_DISABLED',
    error: 'Indisponible en mode démo : les sauvegardes et restaurations ne concernent que votre vraie base.',
  }, 403);
}

function expiredResponse(): Response {
  return json({
    success: false,
    code: 'DEMO_EXPIRED',
    error: `Votre espace de démo a été réinitialisé après ${DEMO_IDLE_MINUTES} minutes d’inactivité. Reconnectez-vous pour démarrer une nouvelle session; les limites quotidiennes par réseau peuvent s’appliquer.`,
  }, 401);
}

async function isRetryableWarming(response: Response): Promise<boolean> {
  if (response.status !== 503) return false;
  try {
    const body = await response.clone().json() as { code?: string; retryable?: boolean };
    return body?.code === 'DEMO_UNAVAILABLE' && body.retryable === true;
  } catch {
    return false;
  }
}

async function loginWithDemoClient(
  app: AppFetch,
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  body: Record<string, unknown>,
  rivetClient: DemoRivetClient,
  ip: string,
  fp: string,
  backend?: 'do',
): Promise<Response> {
  // Separate public-demo abuse budget; never consume a real-account budget.
  // Limit even resumed sessions so the gateway cannot be used without bound.
  if (!isDevMachineHost(new URL(request.url))) {
    const loginQuota = demoHubActor(rivetClient, `demo-login-ip:${(await sha256Hex(`atlas-demo-ip|${ip}`)).slice(0, 32)}`);
    let result: any;
    try { result = await actorCallWithRetry(loginQuota, () => loginQuota.ipQuota({ max: MAX_DEMO_LOGINS_PER_IP_PER_DAY }), 'login-quota'); }
    catch (error) {
      console.error('demo_login_warming', { stage: 'login-quota', reason: safeFailureReason(env, error) });
      return warmingJson(env, ip, fp);
    }
    if (!result || typeof result.ok !== 'boolean') {
      console.error('demo_login_warming', { stage: 'login-quota', reason: safeFailureReason(env, result) });
      return warmingJson(env, ip, fp);
    }
    if (!result.ok) return json({ success: false, code: 'DEMO_QUOTA', quota_scope: 'network_login', retry_at: nextUtcDay(), error: 'Trop de connexions de démo depuis ce réseau aujourd’hui. Réessayez après minuit UTC.' }, 429);
  }
  const sandboxActor = demoHubActor(rivetClient, `demo:${fp}`);

  let status: any;
  try { status = await actorCallWithRetry(sandboxActor, () => sandboxActor.status(), 'login-status'); }
  catch (error) {
    console.error('demo_login_warming', { stage: 'login-status', reason: safeFailureReason(env, error) });
    return warmingJson(env, ip, fp);
  }
  if (status?.ok !== true) {
    console.error('demo_login_warming', { stage: 'login-status', reason: safeFailureReason(env, status) });
    return warmingJson(env, ip, fp);
  }
  const decision = decideDemoSession(status.meta, Date.now());
  const hasLive = decision.action === 'active';
  // Every fresh generation—including the same fingerprint after idle expiry—
  // consumes the existing daily network sandbox budget. A dev machine
  // (localhost / LAN) skips this shared-IP cap for local testing.
  if (!hasLive && !isDevMachineHost(new URL(request.url))) {
    const ipActor = demoHubActor(rivetClient, `demo-ip:${(await sha256Hex(`atlas-demo-ip|${ip}`)).slice(0, 32)}`);
    let quota: any;
    try { quota = await actorCallWithRetry(ipActor, () => ipActor.ipQuota({ max: MAX_NEW_SANDBOXES_PER_IP_PER_DAY }), 'login-ip-quota'); }
    catch (error) {
      console.error('demo_login_warming', { stage: 'login-ip-quota', reason: safeFailureReason(env, error) });
      return warmingJson(env, ip, fp);
    }
    if (typeof quota?.ok !== 'boolean') {
      console.error('demo_login_warming', { stage: 'login-ip-quota', reason: safeFailureReason(env, quota) });
      return warmingJson(env, ip, fp);
    }
    if (!quota.ok) {
      return json({ success: false, code: 'DEMO_QUOTA', quota_scope: 'network_new_session', retry_at: nextUtcDay(), error: 'Trop de sessions de démo depuis ce réseau aujourd’hui. Réessayez après minuit UTC.' }, 429);
    }
  }

  let session: any;
  try { session = await actorCallWithRetry(sandboxActor, () => sandboxActor.session(), 'login-session'); }
  catch (error) {
    console.error('demo_login_warming', { stage: 'login-session', reason: safeFailureReason(env, error) });
    return warmingJson(env, ip, fp);
  }
  if (!session?.ok) {
    console.error('demo_login_warming', { stage: 'login-session', reason: safeFailureReason(env, session) });
    return warmingJson(env, ip, fp);
  }

  const claims: DemoClaims = { fp, gen: Number(session.gen), exp: Number(session.expires_at), ...(backend ? { backend } : {}) };
  const db = demoDbFor(rivetClient, claims);
  if (!db) return json({ success: false, code: 'DEMO_UNAVAILABLE', error: 'Le mode démo est indisponible.' }, 503);

  const loginBody = JSON.stringify({ ...body, username: DEMO_USERNAME, password: DEMO_PASSWORD, turnstile_token: '' });
  const headers = new Headers(request.headers);
  headers.set('Content-Type', 'application/json');
  headers.delete('Content-Length');
  const innerReq = new Request(request.url, { method: 'POST', headers, body: loginBody });

  const sandboxKey = `${claims.fp}:${claims.gen}`;
  const demoEnv = await buildDemoEnv(env, db as unknown as D1Database, sandboxKey);
  const pending = await withSandboxActor(rivetClient, claims, async () => runInDataScope(`demo:${sandboxKey}`, async () => {
    if (!session.seeded) {
      if (!demoSeedEnabled(env)) return json({ success: false, code: 'DEMO_DISABLED', error: 'La démo est désactivée.' }, 503);
      await seedDemoData(db as unknown as D1Database, Date.now());
      await actorCallWithRetry(sandboxActor, () => sandboxActor.seeded({ generation: claims.gen }), 'login-seeded');
    }
    return app(innerReq, demoEnv, ctx);
  }));
  if (!pending) return json({ success: false, code: 'DEMO_UNAVAILABLE', error: 'Le mode démo est indisponible.' }, 503);
  const res = pending.value;

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok && typeof data.token === 'string' && data.token) {
    data.token = await wrapDemoToken(env, claims, data.token);
    data.display_name = 'Compte démo';
    data.displayName = 'Compte démo'; // native clients read the camelCase field
    data.message = demoIntroMessage();
  }
  data.demo = demoInfo({ started_at: session.started_at, expires_at: pending.scope.expiresAt || session.expires_at }, String(session.state));
  return withDemoExpiryHeader(json(data, res.status), pending.scope.expiresAt);
}

function createDemoClientForClaims(
  env: Env,
  claims: DemoClaims,
  createClientFactory?: DemoRivetClientFactory,
): DemoRivetClient | null {
  // Tokens minted by the Durable Object fallback must keep using that sandbox.
  if (claims.backend === 'do') return createDurableDemoClient(env.DEMO_HUB);
  return createDemoRivetClient(env, createClientFactory);
}

async function handleDemoLogin(
  app: AppFetch,
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  body: Record<string, unknown>,
  verifyTurnstile: TurnstileCheck,
  createClientFactory?: DemoRivetClientFactory,
): Promise<Response> {
  // Match the existing Android app's LoginRequest (client: android). This
  // only selects the already-supported native Turnstile policy for demo login;
  // demo isolation and its per-device/network quotas still apply.
  const client = String(body.client || request.headers.get('X-Atlas-Client') || '').trim().toLowerCase();
  const native = client === 'native' || client === 'android';
  const ip = clientIp(request);
  const fp = await fingerprintHash(request, body);
  // A bounded client retry reuses the proof from the first verified Turnstile
  // challenge. It is HMAC-bound to this IP/fingerprint and expires quickly.
  const retryProven = await verifyDemoRetryToken(env, String(body.demo_retry_token || ''), ip, fp);
  if (!retryProven) {
    const ts = await verifyTurnstile(env, String(body.turnstile_token || body['cf-turnstile-response'] || ''), ip, native);
    if (!ts.ok) return json({ success: false, code: 'TURNSTILE_FAILED', error: ts.error || 'Vérification anti-robot requise.' }, 403);
  }

  const rivetClient = createDemoRivetClient(env, createClientFactory);
  const durableClient = createDurableDemoClient(env.DEMO_HUB);
  const candidates: Array<{ client: DemoRivetClient; backend?: 'do' }> = [];
  if (rivetClient) candidates.push({ client: rivetClient });
  if (durableClient) candidates.push({ client: durableClient, backend: 'do' });
  if (!candidates.length) return json({ success: false, code: 'DEMO_UNAVAILABLE', error: 'Le mode démo est indisponible sur ce déploiement.' }, 503);

  let lastWarming: Response | null = null;
  for (let index = 0; index < candidates.length; index++) {
    const demoClient = candidates[index];
    const hasFallback = index < candidates.length - 1;
    let res: Response;
    try {
      const work = loginWithDemoClient(app, request, env, ctx, body, demoClient.client, ip, fp, demoClient.backend);
      if (!hasFallback) {
        res = await work;
      } else {
        void work.catch(() => undefined);
        const raced = await Promise.race([
          work.then((response) => ({ response })),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), DEMO_RIVET_ATTEMPT_TIMEOUT_MS)),
        ]);
        if (raced) res = raced.response;
        else {
          console.error('demo_login_warming', { stage: 'rivet-timeout', reason: 'fallback-durable-object' });
          res = await warmingJson(env, ip, fp);
        }
      }
    } catch (error) {
      console.error('demo_login_unavailable', { stage: 'login', reason: safeFailureReason(env, error) });
      res = await warmingJson(env, ip, fp);
    }
    if (!(await isRetryableWarming(res))) return res;
    lastWarming = res;
  }
  return lastWarming || warmingJson(env, ip, fp);
}

async function handleDemoLoginSafely(...args: Parameters<typeof handleDemoLogin>): Promise<Response> {
  try {
    return await handleDemoLogin(...args);
  } catch (error) {
    // Actor/SQLite startup errors must not leak raw platform internals to login.
    const [, request, env, , body] = args;
    const ip = clientIp(request);
    const fp = await fingerprintHash(request, body || {}).catch(() => 'unknown');
    console.error('demo_login_unavailable', { stage: 'login', reason: safeFailureReason(env, error) });
    // Keep the retry proof alive so the client can retry without repeating Turnstile.
    return warmingJson(env, ip, fp);
  }
}

/**
 * Returns a Response when the request belongs to the demo sandbox (or is the
 * demo config endpoint); `null` lets the caller serve it normally.
 */
export async function handleDemoRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  app: AppFetch,
  verifyTurnstile: TurnstileCheck,
  verifyRealSession?: (request: Request) => Promise<boolean>,
  createClientFactory?: DemoRivetClientFactory,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) return null;

  if (url.pathname === '/api/demo/config' && request.method === 'GET') {
    return json({
      success: true,
      data: {
        enabled: (!!rivetConfig(env) || !!env.DEMO_HUB) && demoSeedEnabled(env),
        highlight: isLocalOrPreview(url, env),
        username: DEMO_USERNAME,
        password: DEMO_PASSWORD,
        minutes: DEMO_IDLE_MINUTES,
        idle_minutes: DEMO_IDLE_MINUTES,
        window_hours: DEMO_NETWORK_WINDOW_HOURS,
        message: demoIntroMessage(),
      },
    });
  }

  // Authenticated opt-in: a real, device-bound session replaces public captcha,
  // but the same device/network sandbox quotas and isolation still apply.
  if (url.pathname === '/api/demo/start' && request.method === 'POST') {
    const auth = request.headers.get('Authorization') || '';
    if (!auth.startsWith('Bearer ') || auth.slice(7).startsWith(DEMO_TOKEN_PREFIX) || !verifyRealSession || !await verifyRealSession(request)) {
      return json({ success: false, code: 'UNAUTHORIZED', error: 'Session réelle valide requise.' }, 401);
    }
    const loginUrl = new URL('/api/auth/login', request.url);
    const headers = new Headers(request.headers);
    headers.delete('Authorization'); headers.delete('Content-Length');
    const loginRequest = new Request(loginUrl, { method: 'POST', headers });
    return handleDemoLoginSafely(app, loginRequest, env, ctx, {}, async () => ({ ok: true }), createClientFactory);
  }

  if (url.pathname === '/api/auth/login' && request.method === 'POST') {
    const body = (await request.clone().json().catch(() => null)) as Record<string, unknown> | null;
    if (body && String(body.username ?? '').trim().toLowerCase() === DEMO_USERNAME && String(body.password ?? '') === DEMO_PASSWORD) {
      return handleDemoLoginSafely(app, request, env, ctx, body, verifyTurnstile, createClientFactory);
    }
    return null;
  }

  const auth = request.headers.get('Authorization') || '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const queryToken = url.searchParams.get('token') || '';
  const ticket = url.searchParams.get('rt') || '';
  const wrapped = bearer.startsWith(DEMO_TOKEN_PREFIX)
    ? bearer
    : queryToken.startsWith(DEMO_TOKEN_PREFIX)
      ? queryToken
      : ticket.startsWith(DEMO_TOKEN_PREFIX) && !bearer && !queryToken
        ? ticket
        : '';
  if (!wrapped) return null;

  const parsed = await unwrapDemoToken(env, wrapped);
  if (!parsed) return json({ success: false, code: 'UNAUTHORIZED', error: 'Session de démo invalide.' }, 401);
  // `claims.exp` is a signed login-time snapshot, not a fixed token lifetime.
  // Rivet's generation-checked idle deadline is authoritative and slides on activity.
  if (url.pathname === '/api/demo/session' && request.method === 'GET') {
    try {
      const client = createDemoClientForClaims(env, parsed.claims, createClientFactory);
      if (!client) return json({ success: false, code: 'DEMO_UNAVAILABLE' }, 503);
      // This visible-client sync clamps stale deadlines without allocating a new generation.
      const touchActor = demoHubActor(client, `demo:${parsed.claims.fp}`);
      const touch = await actorCallWithRetry(touchActor, () => touchActor.touch({ generation: parsed.claims.gen }), 'session-touch');
      if (touch?.ok !== true) return touch?.expired ? expiredResponse() : json({ success: false, code: 'DEMO_UNAVAILABLE' }, 503);
      return json({ success: true, data: { expires_at: touch.expires_at, server_now: touch.server_now, idle_minutes: DEMO_IDLE_MINUTES } });
    } catch { return json({ success: false, code: 'DEMO_UNAVAILABLE' }, 503); }
  }
  const offLimits = demoOffLimitsResponse(url.pathname, request.method);
  if (offLimits) return offLimits;

  const headers = new Headers(request.headers);
  if (bearer === wrapped) headers.set('Authorization', `Bearer ${parsed.inner}`);
  const nextUrl = new URL(request.url);
  if (queryToken === wrapped) nextUrl.searchParams.set('token', parsed.inner);
  const viaTicket = ticket === wrapped && bearer !== wrapped && queryToken !== wrapped;
  if (viaTicket) nextUrl.searchParams.set('rt', parsed.inner);
  const init: RequestInit & { duplex?: string } = { method: request.method, headers, redirect: request.redirect };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
    init.duplex = 'half';
  }
  const innerReq = new Request(nextUrl.toString(), init);
  const client = createDemoClientForClaims(env, parsed.claims, createClientFactory);
  const res = await runInSandbox(app, env, ctx, parsed.claims, innerReq, client);
  return viaTicket ? relinkTicket(res, parsed.inner, wrapped) : res;
}

/**
 * The combined report links to its sections with the same ticket: swap the
 * inner ticket for the wrapped one so those links stay in the sandbox too.
 */
export async function relinkTicket(res: Response, inner: string, wrapped: string): Promise<Response> {
  const type = res.headers.get('Content-Type') || '';
  if (!type.includes('text/html') || !inner) return res;
  const html = await res.text();
  const headers = new Headers(res.headers);
  headers.delete('Content-Length');
  return new Response(html.split(inner).join(encodeURIComponent(wrapped)), { status: res.status, statusText: res.statusText, headers });
}
