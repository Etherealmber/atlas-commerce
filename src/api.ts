import type { BackupFailureCode, BackupFailureDetail, BackupFailureReason, BackupFailureStage, BackupSkipReason } from '../shared/backupDiagnostics';

export type WorkStatusSource = {
  availability: string;
  items: { id: string; title: string | null; status: string; url?: string }[];
  next_cursor: string | null;
  error?: string | null;
};

import { journalDeviceContext } from './lib/journalDeviceContext';
import { reportCrash } from './lib/crashReporter';
import { getDemoSession, isDemoToken, setDemoSession } from './lib/demoSession';
import { readAgentStream } from './lib/agentStream';
import { getToken, clearToken, refreshSessionRole, getRefreshedTokenFor } from './auth';
import { getLang } from './i18n/core';
import { getCachedFingerprint } from './fingerprint';
import { getApiBase, isNativeApp } from './config';
import { getDesktopApiProxy } from './lib/desktopBridge';
import { noteProxyOffline, noteProxyOnline } from './lib/networkStatus';
import { uiToast } from './components/AppDialogs';
import { dedupedGet, invalidateGetCache, peekFreshGet } from './lib/perf';
import { desktopFetch } from './lib/desktopBridge';
import { isStrictOfflineMode, OFFLINE_MODE_ERROR_CODE } from './lib/offlineMode';

/** Throw when strict desktop offline mode blocks any remote request. */
function assertNetworkAllowed(): void {
  if (isStrictOfflineMode()) {
    throw Object.assign(new Error('Mode hors ligne actif : accès réseau désactivé.'), {
      code: OFFLINE_MODE_ERROR_CODE,
      status: 0,
    });
  }
}

/** Only fixed, bounded diagnostic values from the server are reported. */
export function schemaInitializingStack(details: any): string {
  const allowed = (value: unknown, values: string[]) => values.includes(String(value)) ? String(value) : 'unknown';
  const migration = allowed(details?.migration, ['auto_sql_migrations_0013_0020', 'offline_ops_schema_v20']);
  const phase = allowed(details?.phase, ['starting', 'offline', 'cash', 'attendance', 'payroll', 'accounting', 'dunning', 'dgi']);
  const age = allowed(details?.age, ['under_10s', '10s_to_1m', '1m_to_5m', 'over_5m']);
  const ms = details?.waiterLimitMs;
  const limit = typeof ms === 'number' && Number.isInteger(ms) && ms >= 1000 && ms <= 60000 ? `${ms / 1000}s` : 'unknown';
  return `SCHEMA_INITIALIZING: migration=${migration}; phase=${phase}; age=${age}; waiter_limit=${limit}. Observation côté isolate, pas preuve de cause.`;
}
let lastSchemaWaitNotice = 0;

/** Resolve on each use so Capacitor native is detected reliably */
export function getBase(): string {
  return getApiBase();
}
/** @deprecated use getBase() — kept for existing imports */
export const BASE = getApiBase();

/** TTL for low-volatility GET responses (settings, categories, units) + refresh cooldowns. */
const GET_CACHE_TTL: Record<string, number> = {
  '/api/settings': 60_000,
  '/api/categories': 120_000,
  '/api/units': 120_000,
  '/api/stock-locations': 60_000,
  '/api/inventory/locations': 60_000,
  '/api/nav-badges': 15_000,
  '/api/alerts': 15_000,
  '/api/auth/me': 15_000,
  '/api/hub/snapshot': 10_000,
  '/api/dashboard': 20_000,
  '/api/invoices': 20_000,
  '/api/bills': 20_000,
  '/api/receipts': 20_000,
  '/api/clients': 20_000,
  '/api/vendors': 20_000,
  '/api/employees': 20_000,
  '/api/mobile-actions': 10_000,
  '/api/reports/aging': 20_000,
  '/api/inventory/reorder': 20_000,
};

/** Synchronous fresh cache access for initial rendering; never crosses sessions. */
export function peekCachedSettings(): { data: any } | undefined {
  const token = getToken();
  if (!token) return undefined;
  return peekFreshGet(cacheKey('/api/settings', token));
}

export function peekCachedQuotes(): { data: any[] } | undefined {
  const token = getToken();
  return token ? peekFreshGet(cacheKey('/api/invoices?status=quote', token)) : undefined;
}

function cacheKey(path: string, token: string | null): string {
  return `GET:${path}:session:${token || ''}:base:${getApiBase()}:lang:${getLang()}`;
}

function cacheTtlForPath(path: string): number {
  if (path === '/api/invoices?status=quote') return 20_000;
  const base = path.split('?')[0];
  // Short fresh window: stock may change on other devices.
  if (base === '/api/products' || /^\/api\/products\/\d+$/.test(base)) return 15_000;
  return GET_CACHE_TTL[base] ?? 0;
}

/** How long an expired list/read response may still render while refreshing in the background. */
function cacheStaleForPath(path: string): number {
  const base = path.split('?')[0];
  if (base === '/api/products' || /^\/api\/products\/\d+$/.test(base)) return 120_000;
  return GET_CACHE_TTL[base] ? 120_000 : 0;
}

function syncDemoIdleDeadline(response: Response, token: string | null): void {
  if (!isDemoToken(token) || typeof window === 'undefined') return;
  const expiresAt = Number(response.headers.get('X-Atlas-Demo-Expires-At'));
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return;
  const current = getDemoSession();
  if (current && expiresAt > current.expires_at) setDemoSession({ ...current, expires_at: expiresAt });
}

async function requestRaw<T>(path: string, options?: RequestInit & { silent?: boolean; onAgentEvent?: (event: string, data: any) => void }): Promise<T> {
  assertNetworkAllowed();
  const token = getToken();
  const requestBase = getApiBase();
  let requestToken = token;
  const assertNotAborted = () => {
    if (options?.signal?.aborted) throw new DOMException('Request aborted', 'AbortError');
  };
  const assertRequestIdentity = () => {
    assertNotAborted();
    if (getToken() !== requestToken || getApiBase() !== requestBase) {
      throw Object.assign(new Error('La session a changé ou le serveur a changé. Réessayez.'), { roleRefreshFailure: true });
    }
  };
  // Public PC QR creation binds no identity; do not delay its first request
  // behind canvas/WebGL fingerprinting. Redemption still computes a fingerprint.
  const fp = path.split('?')[0] === '/api/auth/qr/pc-session' ? 'none' : await getCachedFingerprint().catch(() => 'none');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept-Language': getLang(),
    'X-Device-Fingerprint': fp,
    ...(options?.headers as Record<string, string>),
  };
  const journalContext = journalDeviceContext();
  if (journalContext) headers['X-Atlas-Journal-Context'] = journalContext;
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const method = String(options?.method || 'GET').toUpperCase();
  const isIdempotentGet = method === 'GET' || method === 'HEAD';
  // A migration owner can outlive several bounded waiter windows; allow a few
  // schema-only cooldown retries without increasing generic GET retry volume.
  const backgroundPoll = method === 'GET' && (path.split('?')[0] === '/api/nav-badges' || path.split('?')[0] === '/api/admin/backups/restore-status');
  const maxAttempts = backgroundPoll ? 1 : isIdempotentGet ? 6 : 1;
  const maxSchemaBusyRetries = 3;
  const maxTransientGetRetries = 2;
  let schemaBusyRetries = 0;
  let transientGetRetries = 0;
  let res: Response | null = null;
  const desktopProxy = getDesktopApiProxy();
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      assertRequestIdentity();
      if (desktopProxy) {
        // Desktop shell: the host adds its vault token and forwards the call.
        let proxied;
        try {
          proxied = await desktopProxy({
            path,
            method,
            headers,
            body: typeof options?.body === 'string' ? options.body : options?.body == null ? undefined : String(options.body),
            signal: options?.signal ?? undefined,
          });
          noteProxyOnline();
        } catch (proxyError) {
          noteProxyOffline();
          throw proxyError;
        }
        assertRequestIdentity();
        const noBodyStatus = proxied.status === 204 || proxied.status === 205 || proxied.status === 304;
        const rawBody = proxied.body;
        let bodyInit: BodyInit | null = null;
        if (!noBodyStatus && rawBody != null && rawBody !== '') {
          if (typeof rawBody === 'string') bodyInit = rawBody;
          else if (rawBody instanceof ArrayBuffer || ArrayBuffer.isView(rawBody)) bodyInit = rawBody as unknown as BodyInit;
          else bodyInit = JSON.stringify(rawBody);
        }
        const responseHeaders: Record<string, string> = {};
        const proxiedHeaders = proxied.headers || {};
        const hasContentType = Object.keys(proxiedHeaders).some((key) => key.toLowerCase() === 'content-type');
        if (bodyInit !== null && typeof rawBody !== 'string' && !(rawBody instanceof ArrayBuffer) && !ArrayBuffer.isView(rawBody) && !hasContentType) {
          responseHeaders['Content-Type'] = 'application/json';
        }
        for (const [key, value] of Object.entries(proxiedHeaders)) responseHeaders[key] = String(value);
        res = new Response(bodyInit, { status: proxied.status, headers: responseHeaders });
      } else {
        res = await desktopFetch(`${requestBase}${path}`, { ...options, headers });
      }
      assertRequestIdentity();
      if (res.status === 409 && token && ((await res.clone().json().catch(() => ({}))) as { code?: string })?.code === 'ROLE_CHANGED') {
        assertRequestIdentity();
        // Concurrent requests may already have refreshed this token. The base
        // must still match before any refresh or replay sends credentials.
        if (getApiBase() !== requestBase) throw Object.assign(new Error('Le serveur a changé. Réessayez.'), { roleRefreshFailure: true });
        const refreshed = await refreshSessionRole(token, fp, options?.signal ?? undefined);
        assertNotAborted();
        if (refreshed === 'updated') {
          // A delayed response must never be retried under a different account.
          const nextToken = getRefreshedTokenFor(token);
          if (!nextToken) throw Object.assign(new Error('La session a changé. Réessayez.'), { roleRefreshFailure: true });
          headers.Authorization = `Bearer ${nextToken}`;
          requestToken = nextToken;
          assertRequestIdentity();
          res = await desktopFetch(`${requestBase}${path}`, { ...options, headers });
          assertRequestIdentity();
        } else if (refreshed === 'invalid' && getToken() === token) {
          clearToken();
          if (!window.location.pathname.includes('/login')) window.location.href = '/login?reason=UNAUTHORIZED';
          throw Object.assign(new Error('Session invalide. Reconnectez-vous.'), { roleRefreshFailure: true });
        } else {
          throw Object.assign(new Error('Impossible d’actualiser les permissions. Réessayez.'), { roleRefreshFailure: true });
        }
      }
      // Retry transient upstream / edge errors on GET only.
      if (isIdempotentGet && (res.status === 502 || res.status === 503 || res.status === 504) && attempt < maxAttempts - 1) {
        const retryAfter = res.headers.get('Retry-After');
        const body = res.status === 503 ? await res.clone().json().catch(() => ({})) as { code?: string; details?: { reason?: string }; diagnostic?: { reason?: string } } : {};
        const code = body.code;
        // A schema-busy response is safe to retry only for GET/HEAD and only
        // within the server's short Retry-After window. A few bounded cycles
        // let longer legacy migrations finish without competing or overlapping.
        if (code === 'SERVICE_UNAVAILABLE' && body.details?.reason === 'SCHEMA_INITIALIZING' && retryAfter) {
          const seconds = Number(retryAfter);
          if (schemaBusyRetries < maxSchemaBusyRetries && Number.isFinite(seconds) && seconds > 0 && seconds <= 3) {
            schemaBusyRetries += 1;
            if (!options?.silent && Date.now() - lastSchemaWaitNotice > 10_000) {
              lastSchemaWaitNotice = Date.now();
              try { uiToast('Initialisation en cours. Nouvelle tentative dans quelques instants…', 'info'); } catch { /* */ }
            }
            await new Promise((r) => setTimeout(r, seconds * 1000));
            continue;
          }
          break;
        }
        // Retrying a known permanent configuration/decryption failure only adds load.
        if (code === 'AGENT_STORAGE_UNAVAILABLE' && ['key_missing', 'key_invalid', 'configuration', 'access_denied', 'endpoint_unavailable', 'decrypt_failed', 'invalid_response'].includes(body.diagnostic?.reason || '')) break;
        // Quota exhaustion and other requested cool-downs are not transient.
        if (code === 'DB_QUOTA_EXCEEDED' || code === 'JOURNAL_R2_ONLY' || code === 'JOURNAL_SUPABASE_UNAVAILABLE' || retryAfter) break;
        if (transientGetRetries < maxTransientGetRetries) {
          const delayMs = 250 * 2 ** transientGetRetries;
          transientGetRetries += 1;
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
      }
      break;
    } catch (e) {
      if ((e as any)?.roleRefreshFailure || (e as any)?.name === 'AbortError') throw e;
      if (isIdempotentGet && attempt < maxAttempts - 1 && transientGetRetries < maxTransientGetRetries) {
        const delayMs = 250 * 2 ** transientGetRetries;
        transientGetRetries += 1;
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      const msg = 'Pas de connexion réseau — vérifiez internet ou réessayez';
      if (!options?.silent) { try { uiToast(msg, 'error'); } catch { /* */ } }
      throw new Error(msg, { cause: e });
    }
  }
  if (!res) {
    const msg = 'Pas de connexion réseau — vérifiez internet ou réessayez';
    try { uiToast(msg, 'error'); } catch { /* */ }
    throw new Error(msg);
  }
  // Discard late responses from a session that has since been replaced. This
  // also prevents old-account responses from warming the new account's cache.
  assertRequestIdentity();
  syncDemoIdleDeadline(res, requestToken);
  if (res.ok && options?.onAgentEvent && res.headers.get('content-type')?.includes('text/event-stream') && res.body) {
    const data = await readAgentStream(res.body, options.onAgentEvent, () => {
      assertRequestIdentity();
    });
    return { data } as T;
  }
  if (res.ok && options?.onAgentEvent) throw new Error('Le flux de l’agent est indisponible. Réessayez.');
  const text = await res.text();
  assertRequestIdentity();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    // Server returned non-JSON (HTML login page, empty body, etc.)
    const preview = (text || '').slice(0, 80).replace(/\s+/g, ' ');
    if (!res.ok) {
      if (res.status === 401) {
        const code = isDemoToken(requestToken) ? 'DEMO_EXPIRED' : 'UNAUTHORIZED';
        clearToken();
        if (typeof window !== 'undefined' && !window.location.pathname.includes('/login')) {
          window.location.href = '/login?reason=' + code;
        }
        const msg = 'Session expirée ou accès refusé. Reconnectez-vous.';
        try { uiToast(msg, 'error'); } catch { /* */ }
        throw new Error(msg);
      }
      if (res.status === 403) {
        throw new Error('Accès refusé. Votre session reste active.');
      }
      const msg =
        res.status >= 500
          ? `Erreur serveur (${res.status}). Réessayez plus tard.`
          : `Réponse invalide du serveur (${res.status}). Vérifiez la connexion API.`;
      try { uiToast(msg, 'error'); } catch { /* */ }
      throw new Error(msg);
    }
    if (/<!DOCTYPE|<html/i.test(text || '')) {
      if (res.status === 429) {
        throw new Error('Limite Cloudflare atteinte. Réessayez dans quelques minutes.');
      }
      if (res.status >= 500 || res.status === 0) {
        throw new Error(`Erreur serveur (${res.status || 'réseau'}). Réessayez plus tard.`);
      }
      // SPA index.html served for /api/* means the Worker route missed the path
      throw new Error(
        'L’API a renvoyé une page HTML au lieu de JSON (route Worker manquante ou timeout). Rechargez après déploiement.',
      );
    }
    throw new Error(
      preview
        ? `Réponse invalide du serveur. (${preview}…)`
        : 'Réponse invalide du serveur. Vérifiez le réseau et l\'URL API.',
    );
  }

  if (res.status === 401) {
    const code = isDemoToken(requestToken) ? 'DEMO_EXPIRED' : (data.code || 'UNAUTHORIZED');
    // Wrong password on a confirm-action must NOT destroy the session
    if (code === 'BAD_PASSWORD' || code === 'PASSWORD_REQUIRED') {
      const err: any = new Error(
        code === 'PASSWORD_REQUIRED'
          ? 'Veuillez saisir votre mot de passe.'
          : 'Mot de passe incorrect. Vérifiez et réessayez.',
      );
      err.code = code;
      err.status = 401;
      err.body = data;
      throw err;
    }
    assertRequestIdentity();
    clearToken();
    try {
      sessionStorage.setItem('atlas_session_toast', data.error || 'Session expirée. Reconnectez-vous.');
    } catch { /* */ }
    if (!window.location.pathname.includes('/login')) {
      window.location.href = '/login?reason=' + encodeURIComponent(code);
    }
    const err: any = new Error(data.error || 'Session expirée. Reconnectez-vous.');
    err.code = code;
    err.status = 401;
    throw err;
  }
  // 403: password / role failures must NOT destroy the session
  if (res.status === 403) {
    const code = data.code || '';
    if (code === 'BAD_PASSWORD' || code === 'PASSWORD_REQUIRED') {
      const err: any = new Error(
        code === 'PASSWORD_REQUIRED'
          ? 'Veuillez saisir votre mot de passe.'
          : 'Mot de passe incorrect. Vérifiez et réessayez.',
      );
      err.code = code;
      err.status = 403;
      err.body = data;
      throw err;
    }
    if (code === 'FORBIDDEN_ROLE' || code === 'OWNER_ONLY') {
      const err: any = new Error(data.error || 'Action non autorisée pour votre rôle.');
      err.code = code;
      err.status = 403;
      throw err;
    }
    const err: any = new Error(data.error || 'Accès refusé');
    err.code = code;
    err.status = 403;
    throw err;
  }
  if (res.status === 429) {
    const msg = data.error || 'Trop de requêtes — réessayez dans une minute';
    const silent429 =
      !!(options as any)?.silent ||
      path.includes('/api/admin/agent/threads') ||
      /sync agent|Stockage R2/i.test(msg);
    if (!silent429) {
      try { uiToast(msg, 'error'); } catch { /* */ }
    }
    const err: any = new Error(msg);
    err.code = data.code;
    err.status = res.status;
    err.body = data;
    throw err;
  }
  // Agent stream/provider request failures must surface as explicit errors,
  // never as silent refusals or masked 200s.
  if (res.status === 400 && (data.code === 'AGENT_PROVIDER_REQUEST' || path.includes('/api/assist/chat'))) {
    const msg = data.error || 'Requête fournisseur invalide. Réessayez.';
    const err: any = new Error(msg);
    err.code = data.code || 'AGENT_PROVIDER_REQUEST';
    err.status = 400;
    err.body = data;
    try { uiToast(msg, 'error'); } catch { /* */ }
    throw err;
  }
  if (!res.ok || data.success === false) {
    // Report only the fixed storage failure code on the relevant endpoints.
    // Never include a thread ID, prompt, URL, upstream message or server body.
    const agentStoragePath = /^\/api\/admin\/agent\/threads(?:\/[^/?]+)?(?:\?.*)?$/.test(path) || /^\/api\/assist\/chat(?:\/stream)?(?:\?.*)?$/.test(path);
    if (token && !isDemoToken(token) && agentStoragePath && res.status === 503 && data.code === 'AGENT_STORAGE_UNAVAILABLE') {
      const error = new Error('Stockage Agent indisponible : réponse 503');
      error.stack = '';
      // The server category is untrusted: allowlist it before including it in reports.
      const categories = ['configuration', 'access_denied', 'endpoint_unavailable', 'upstream', 'network', 'invalid_response', 'key_missing', 'key_invalid', 'decrypt_failed'];
      const diagnostic = data.diagnostic;
      const detail = diagnostic?.stage === 'list' && categories.includes(diagnostic?.reason)
        ? `Étape : liste ; catégorie : ${diagnostic.reason}.` : 'Cause non déterminée.';
      reportCrash(error, { route: '/application', componentStack: `AGENT_STORAGE_UNAVAILABLE : ${detail} Exécuter le diagnostic propriétaire en lecture seule ; ne pas remplacer la clé existante.` });
    }
    // Report this specific exhausted initialization error, without URL, query,
    // request body or other potentially sensitive request data. Never retry writes.
    if (!backgroundPoll && res.status === 503 && data.code === 'SERVICE_UNAVAILABLE' &&
        (data.details?.reason === 'SCHEMA_INITIALIZING' || data.error === 'Initialisation en cours. Réessayez dans quelques instants.')) {
      // These values are allowlisted: never include paths, query strings, SQL,
      // database errors or arbitrary server-supplied text in issue diagnostics.
      const componentStack = schemaInitializingStack(data.details);
      reportCrash(new Error('Initialisation du schéma indisponible après attente'), { route: '/application', componentStack });
    }
    let msg = data.error || `Erreur (${res.status})`;
    if (/no such column:\s*tax_rate/i.test(msg)) {
      msg = 'Schéma base à jour manquant (TVA). Rechargez après déploiement — migration automatique.';
    } else if (/SQLITE_ERROR|D1_ERROR/i.test(msg)) {
      msg = 'Erreur base de données. Réessayez ou contactez le support si cela persiste.';
    }
    const silent =
      !!(options as any)?.silent ||
      /Stockage R2/i.test(msg) ||
      path.includes('/api/admin/agent/threads');
    // Toast for server / rate / network-class failures (not every 400 validation)
    if (!silent && (res.status >= 500 || res.status === 0)) {
      try { uiToast(msg, 'error'); } catch { /* */ }
    }
    const err: any = new Error(msg);
    err.code = data.code;
    err.status = res.status;
    err.duplicate = data.duplicate;
    err.matches = data.matches;
    err.force_required = data.force_required;
    err.hint = data.hint;
    err.body = data;
    throw err;
  }
  return data;
}

/**
 * Public request helper:
 * - GET: in-flight dedupe + optional short TTL cache for reference data
 * - Mutations: invalidate related GET caches
 */
async function request<T>(path: string, options?: RequestInit & { silent?: boolean; onAgentEvent?: (event: string, data: any) => void }): Promise<T> {
  const method = (options?.method || 'GET').toUpperCase();
  if (method === 'GET') {
    // Explicit refreshes must not reuse a request that started before a mutation.
    if (options?.cache === 'no-store' || options?.signal || options?.headers || options?.onAgentEvent) return requestRaw<T>(path, options);
    const ttl = cacheTtlForPath(path);
    // A cached or in-flight response belongs to the exact authenticated session.
    return dedupedGet(cacheKey(path, getToken()), () => requestRaw<T>(path, options), ttl, cacheStaleForPath(path));
  }
  const result = await requestRaw<T>(path, options);
  // Invalidate list/reference caches after writes
  // Stock and sales endpoints also change derived product quantities.
  if (/\/(products|stock|inventory|invoices|bills|receipts|mobile-actions|adjust-stock|cycle-count|transfer|import)(?:\/|\?|$)/.test(path)) invalidateGetCache('GET:/api/products');
  if (path.includes('/categories')) invalidateGetCache('GET:/api/categories');
  if (path.includes('/units')) invalidateGetCache('GET:/api/units');
  if (path.includes('/settings')) invalidateGetCache('GET:/api/settings');
  if (path === '/api/auth/me') invalidateGetCache('GET:/api/auth/me');
  if (path.includes('/stock-locations')) invalidateGetCache('GET:/api/stock-locations');
  if (path.includes('/invoices')) invalidateGetCache('GET:/api/invoices');
  if (path.includes('/clients')) invalidateGetCache('GET:/api/clients');
  if (path.includes('/vendors')) invalidateGetCache('GET:/api/vendors');
  invalidateGetCache('GET:/api/nav-badges');
  invalidateGetCache('GET:/api/alerts');
  invalidateGetCache('GET:/api/dashboard');
  invalidateGetCache('GET:/api/hub/snapshot');
  if (path.includes('/bills')) invalidateGetCache('GET:/api/bills');
  // Sidebar badges + page counters: any business mutation (create/pay/delete/status)
  if (
    path.includes('/invoices') ||
    path.includes('/bills') ||
    path.includes('/clients') ||
    path.includes('/vendors') ||
    path.includes('/quotes') ||
    path.includes('/receipts') ||
    path.includes('/products') ||
    path.includes('/payments') ||
    path.includes('/mobile-actions') ||
    path.includes('/stock') ||
    path.includes('/inventory') ||
    path.includes('/remboursement') ||
    path.includes('/credit') ||
    path.includes('/expenses') ||
    path.includes('/balance') ||
    path.includes('/prices') ||
    path.includes('/adjust-stock') ||
    path.includes('/cycle-count') ||
    path.includes('/transfer') ||
    path.includes('/import') ||
    path.includes('/employees')
  ) {
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('atlas-nav-badges-refresh'));
        window.dispatchEvent(new CustomEvent('atlas-lists-refresh', { detail: { path } }));
      }
    } catch { /* */ }
  }
  return result;
}

export type ReportChannel = 'web' | 'android';
export type GithubChannelStatus = { configured: boolean; source: 'env' | 'app' | null; repo: string; secret?: string };
export type GithubReportsStatus = GithubChannelStatus & {
  channels?: Record<ReportChannel, GithubChannelStatus>;
  triage?: { enabled: boolean; model: string; used_today: number; daily_limit: number; paused_until: number | null };
};

export type UpstashDiagnostic = {
  stage: string | null;
  httpStatus: number | null;
  credentialSource: 'worker_env' | 'none';
  reason: string | null;
  errorName?: string | null;
  /** Sanitized Worker fetch error detail with URLs and credentials removed. */
  fetchMessage?: string | null;
  tokenByteLength?: number | null;
  invalidCharacterPosition?: number | null;
};

export type BackupRunHistoryRow = {
  source: 'scheduled' | 'synchronous' | 'unknown';
  started_at: string | null;
  finished_at: string | null;
  outcome: 'created' | 'unchanged' | 'cooldown' | 'failed' | 'unknown';
  changed_tables: number | null;
  bytes: number | null;
  failure_code: BackupFailureCode | null;
  failure_stage: BackupFailureStage | null;
  skip_reason: BackupSkipReason;
};

export const api = {
  getSystemHealth: () => request<{ data: { d1: boolean } }>('/api/admin/database-health', { silent: true }),
  getProviderHealth: () => request<{ data: {
    checked_at: string;
    cache: {
      backend: 'upstash' | 'cloudflare_kv' | 'memory';
      wasmReady: boolean;
      scope: 'worker_isolate';
      hits: number;
      misses: number;
      errors: number;
      writes: number;
      write_errors: number;
      skipped_writes: number;
      last_failure?: {
        operation: 'generation_read' | 'generation_bump' | 'cache_read' | 'cache_write';
        category: string;
        at: string;
        diagnostic: UpstashDiagnostic;
      } | null;
    };
    rivet: {
      selected: boolean;
      configured: boolean;
      connected: boolean;
      status: string;
      actors: {
        counter: { status: string; latency_ms: number | null; read_rpc?: string };
        journalBuffer: { status: string; latency_ms: number | null; pending_count?: number; oldest_pending?: string | null; last_failure?: { reason: string; at: string | null } | null };
        demoHub: { status: string; latency_ms: number | null; read_rpc?: string };
        restoreCoordinator: { status: string; latency_ms: number | null; read_rpc?: string; schema?: number | null };
        authQr: { status: string; latency_ms: number | null; read_rpc?: string; schema?: number | null };
      };
    };
    upstash: {
      selected: boolean;
      configured: boolean;
      connected: boolean;
      status: string;
      failure_category: string | null;
      latency_ms: number | null;
      credential_source: 'worker_env' | 'none';
      readTokenMode: 'readonly' | 'fallback_rw' | 'unavailable';
      diagnostic: UpstashDiagnostic;
      probes: {
        read_write: {
          configured: boolean;
          attempted: boolean;
          connected: boolean | null;
          status: string;
          failure_category: string | null;
          latency_ms: number | null;
          diagnostic: UpstashDiagnostic;
        };
        read_only: {
          configured: boolean;
          attempted: boolean;
          connected: boolean | null;
          status: string;
          failure_category: string | null;
          latency_ms: number | null;
          diagnostic: UpstashDiagnostic;
        };
      };
    };
  } }>('/api/admin/providers-health', { cache: 'no-store', silent: true }),
  getEmployees: (opts?: { status?: string; q?: string; category?: string }) => {
    const p = new URLSearchParams();
    if (opts?.status) p.set('status', opts.status);
    if (opts?.q) p.set('q', opts.q);
    if (opts?.category) p.set('category', opts.category);
    const qs = p.toString();
    return request<{ data: any[]; categories?: string[] }>(`/api/employees${qs ? `?${qs}` : ''}`);
  },
  getEmployee: (id: number) => request<{ data: any }>(`/api/employees/${id}`),
  createEmployee: (body: any) =>
    request('/api/employees', { method: 'POST', body: JSON.stringify(body) }),
  updateEmployee: (id: number, body: any) =>
    request(`/api/employees/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  advanceEmployee: (id: number, body?: { amount?: number; paid_at?: string; note?: string; payment_method?: string; idempotency_key?: string }) => {
    const idempotency_key =
      body?.idempotency_key ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `empadv-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    return request(`/api/employees/${id}/advance`, {
      method: 'POST',
      body: JSON.stringify({ ...body, idempotency_key }),
      headers: { 'Idempotency-Key': idempotency_key },
    });
  },
  payEmployee: (id: number, body?: { amount?: number; paid_at?: string; note?: string; payment_method?: string; idempotency_key?: string }) => {
    const idempotency_key =
      body?.idempotency_key ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `emppay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    return request(`/api/employees/${id}/pay`, {
      method: 'POST',
      body: JSON.stringify({ ...body, idempotency_key }),
      headers: { 'Idempotency-Key': idempotency_key },
    });
  },
  resignEmployee: (
    id: number,
    body: {
      confirm_password?: string;
      reason?: string;
    },
  ) =>
    request(`/api/employees/${id}/resign`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  reactivateEmployee: (id: number) =>
    request(`/api/employees/${id}/reactivate`, { method: 'POST', body: '{}' }),
  deleteEmployee: (id: number, confirm_password: string) =>
    request(`/api/employees/${id}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirm_password }),
    }),
  parseEmployeeId: (body: { data_url?: string; text?: string; images?: string[] }) =>
    request<{ data: { fields: Record<string, string>; found: boolean; source: string; review_message: string } }>(
      '/api/employees/parse-id',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  uploadEmployeeIdDoc: (id: number, body: { data_url: string; file_name?: string; mime?: string }) =>
    request(`/api/employees/${id}/id-document`, { method: 'POST', body: JSON.stringify(body) }),
  employeeIdDocUrl: (id: number) => `/api/employees/${id}/id-document`,


  getClientProductPrices: (clientId: number) =>
    request<{ data: any[] }>(`/api/clients/${clientId}/prices`),
  setClientProductPrice: (clientId: number, productId: number, unit_price: number) =>
    request(`/api/clients/${clientId}/prices/${productId}`, {
      method: 'PUT',
      body: JSON.stringify({ unit_price }),
    }),
  getClientPriceForProduct: (clientId: number, productId: number) =>
    request<{ data: { unit_price: number | null } }>(`/api/clients/${clientId}/price-for/${productId}`),
  getReceivablesAging: () => request<{ data: { buckets: any; rows: any[] } }>('/api/reports/aging'),
  getReorderSuggestions: (limit = 30) =>
    request<{ data: any[] }>(`/api/inventory/reorder-suggestions?limit=${limit}`),


  listWebAuthnCredentials: (all = false) =>
    request<{ data: any[]; meta?: any }>(`/api/auth/webauthn/credentials${all ? '?all=1' : ''}`),
  renameWebAuthnCredential: (id: string, label: string) =>
    request(`/api/auth/webauthn/credentials/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ label }),
    }),
  deleteWebAuthnCredential: (id: string) =>
    request(`/api/auth/webauthn/credentials/delete`, {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),
  getHubSnapshot: () => request<{ data: any }>('/api/hub/snapshot'),
  getDashboard: () => request<{ data: any }>('/api/dashboard'),
  /** KPI sparklines: 2 × days daily points ending today (see worker/routes/metrics.ts). */
  getMetricsDaily: (days = 7) => request<{ data: { days: number; dates: string[]; series: Record<string, (number | null)[]>; kinds: Record<string, 'flow' | 'level'> } }>(`/api/metrics/daily?days=${days}`, { silent: true }),
  importValidate: (body: any) =>
    request('/api/import/validate', { method: 'POST', body: JSON.stringify(body) }),
  importCommit: (body: any) =>
    request('/api/import/commit', { method: 'POST', body: JSON.stringify(body) }),
  mobileWorkStatus: (cursor?: { source: 'in_app' | 'github'; value: string }) =>
    request<{ success: boolean; in_app: WorkStatusSource; trackers: { github: WorkStatusSource } }>(`/api/mobile/work-status${cursor ? `?${cursor.source === 'in_app' ? 'in_app_cursor' : 'github_cursor'}=${encodeURIComponent(cursor.value)}` : ''}`),
  probeExistingAgentKey: () => request<{ data: { result: 'verified' | 'no_sample' | 'inconclusive'; write_test_performed: false } }>('/api/admin/agent-storage-key-check', { method: 'POST', silent: true } as any),
  probeAgentStorage: () => request<{ data: { key_self_test: 'pass' | 'fail'; key_error?: 'missing' | 'invalid_format' | 'crypto_unavailable'; read_rpc: 'pass' | 'fail' | 'not_checked'; selected_storage?: 'r2' | 'supabase' | 'supabase-preview'; contract_verified?: boolean; supabase_advertised?: boolean; list_rpc?: 'pass' | 'fail'; list_error?: 'configuration' | 'access_denied' | 'endpoint_unavailable' | 'upstream' | 'network' | 'invalid_response'; read_error?: 'configuration' | 'access_denied' | 'endpoint_unavailable' | 'upstream' | 'network' | 'invalid_response'; storage_mode_changed: false; write_test_performed: false } }>('/api/admin/agent-storage-probe', { method: 'POST', silent: true } as any),
  assistStatus: () => request<{ data: { configured: boolean; provider?: string; model?: string; web_search?: boolean; hint?: string; agent_history?: { storage: 'r2' | 'supabase' | 'supabase-preview'; version_type: 'string'; require_expected_version: boolean; retention_days: number | null; image_api: 'experimental' | 'unavailable'; physical_cleanup: 'asynchronous' | 'disabled' | 'legacy'; operation_receipts?: 'preview-v1' } | null } }>('/api/assist/status'),
  getAssistProvider: () =>
    request<{ data: { provider: string; groqConfigured?: boolean; groqModel?: string } }>(
      '/api/settings/assist-provider',
    ),
  setAssistProvider: (provider: 'groq') =>
    request<{ data: { provider: string }; message?: string }>('/api/settings/assist-provider', {
      method: 'PUT',
      body: JSON.stringify({ provider }),
    }),
  requestAgentDataEmail: (email: string) => request<{ data: { verificationSent: boolean } }>('/api/agent/data-request/email', { method: 'POST', body: JSON.stringify({ email }), silent: true }),
  confirmAgentDataEmail: (code: string) => request<{ data: { linkSent: boolean } }>('/api/agent/data-request/confirm-email', { method: 'POST', body: JSON.stringify({ code }), silent: true }),
  redeemAgentDataLink: (token: string) => request<{ data: { authorized: boolean } }>('/api/agent/data-request/redeem', { method: 'POST', body: JSON.stringify({ token }), silent: true }),
  listAgentThreads: () =>
    request<{ data: { id: string; title: string; updated_at?: string; message_count?: number; summary_pending?: boolean }[]; meta?: { unreadable_count?: number; pending_count?: number; storage?: string } }>('/api/admin/agent/threads', { silent: true }),
  getAgentThread: (id: string) =>
    request<{ data: { title?: string; messages?: any[]; updated_at?: string }; meta?: { version: string | null; empty?: boolean; storage?: string } }>(`/api/admin/agent/threads/${encodeURIComponent(id)}`, { silent: true, cache: 'no-store' }),
  putAgentThread: (id: string, body: { title?: string; messages?: any[]; expected_version?: string | null; operation_id?: string }) =>
    request<{ data: { id: string; storage: string; version: string; operation_id?: string; current_version?: string; replayed?: boolean } }>(`/api/admin/agent/threads/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body), silent: true } as any),
  /** Isolated preview only; production image routes remain unavailable. */
  uploadAgentPreviewImage: (threadId: string, dataUrl: string) =>
    request<{ data: { id: string } }>(`/api/admin/agent/threads/${encodeURIComponent(threadId)}/images`, { method: 'POST', body: JSON.stringify({ data_url: dataUrl }), silent: true }),
  getAgentPreviewImage: (threadId: string, imageId: string) =>
    request<{ data: { data_url: string } }>(`/api/admin/agent/threads/${encodeURIComponent(threadId)}/images/${encodeURIComponent(imageId)}`, { silent: true, cache: 'no-store' }),
  getAgentWriteReceipt: (id: string, operationId: string) =>
    request<{ data: { operation_id: string; version: string; current_version: string; storage: string } }>(`/api/admin/agent/threads/${encodeURIComponent(id)}/operations/${encodeURIComponent(operationId)}`, { silent: true, cache: 'no-store' }),
  deleteAgentThread: (id: string) =>
    request<{ success: boolean }>(`/api/admin/agent/threads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /* v225 — agent governance, privacy deletes, 2FA, devices */
  dbMigrateStatus: () => request<{ data: { enabled: boolean; primary: string; source: { name: string; rows: number }[]; target: { name: string; rows: number }[] } }>('/api/admin/db-migrate/status'),
  dbMigrateCopy: (body: { tables?: string[]; cursor?: Record<string, number> }) => request<{ data: { copied: Record<string, number>; cursor: Record<string, number>; done: string[]; remainingBudget: number } }>('/api/admin/db-migrate/copy', { method: 'POST', body: JSON.stringify(body) } as any),
  dbMigrateCutover: (on: boolean) => request<{ data: { primary: string } }>('/api/admin/db-migrate/cutover', { method: 'POST', body: JSON.stringify({ on }) } as any),
  getAgentPolicy: () => request<{ data: { blocked: boolean; userId?: number | null; ownerUid?: string | null; quotaPreview?: boolean; isAdmin: boolean; dailyUsed: number; weeklyUsed: number; dailyReserved?: number; weeklyReserved?: number; dailyLimit: number; weeklyLimit: number } }>('/api/agent/policy'),
  getAgentQuotaPreview: () => request<{ data: { userId: number | null; status: { dailyUsed: number; dailyReserved: number; weeklyUsed: number; weeklyReserved: number; dailyResetsAt: string; weeklyResetsAt: string }; usage: import('./lib/agentUsagePreview').UsageRow[] } }>('/api/agent/quota-preview', { silent: true, cache: 'no-store' }),
  getAgentAdminUsagePreview: () => request<{ data: { usage: import('./lib/agentUsagePreview').AdminUsageRow[] } }>('/api/agent/quota-preview/admin-usage', { silent: true, cache: 'no-store' }),
  postAgentUsage: (tokens: number) => request<{ data: { unlimited?: boolean; dailyUsed?: number; weeklyUsed?: number } }>('/api/agent/usage', { method: 'POST', body: JSON.stringify({ tokens }), silent: true } as any),
  flagAgentAbuse: (reason: string) => request('/api/agent/flag', { method: 'POST', body: JSON.stringify({ reason }), silent: true } as any),
  getAgentControls: () => request<{ data: any[] }>('/api/admin/agent-controls'),
  setAgentAccess: (username: string, action: 'block' | 'restore') => request('/api/admin/agent-access', { method: 'POST', body: JSON.stringify({ username, action }) }),
  requestAgentDataOtp: () => request<{ emailed: boolean; message: string; otp?: string }>('/api/settings/agent-data/request-delete-otp', { method: 'POST', body: '{}' }),
  deleteAgentData: (otp: string) => request<{ data: { removed: number } }>('/api/settings/agent-data/delete', { method: 'POST', body: JSON.stringify({ otp }) }),
  requestAccountOtp: () => request<{ emailed: boolean; message: string; otp?: string }>('/api/settings/account/request-delete-otp', { method: 'POST', body: '{}' }),
  deleteAccount: (otp: string) => request('/api/settings/account/delete', { method: 'POST', body: JSON.stringify({ otp }) }),
  get2fa: () => request<{ data: { enabled: boolean } }>('/api/settings/2fa'),
  put2fa: (enabled: boolean) => request<{ data: { enabled: boolean } }>('/api/settings/2fa', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  getDevices: () => request<{ data: { fingerprint: string; full: string; last_ip: string; last_seen: string; user_agent: string; current: boolean }[] }>('/api/auth/devices'),
  revokeDevice: (fingerprint: string) => request('/api/auth/devices/revoke', { method: 'POST', body: JSON.stringify({ fingerprint }) }),
  // v0.7.5 — déconnexion volontaire : marque l'appareil reprenable 30 j (sans OTP au retour)
  selfLogout: () => request('/api/auth/logout', { method: 'POST' }),
  assistChat: (
    message: string,
    opts?: {
      task?: string;
      silent?: boolean;
      timezone?: string;
      thread_id?: string;
      user_message?: string;
      page_path?: string;
      page_title?: string;
      exec_mode?: string;
      include_reasoning?: boolean;
      agent_perm_mode?: string;
      reasoning_effort?: 'none' | 'low' | 'medium' | 'high';
      use_memory?: boolean;
      web_search?: boolean;
      signal?: AbortSignal;
      onAgentEvent?: (event: string, data: any) => void;
      images?: string[];
      product?: {
        name: string;
        category?: string;
        sku?: string;
        unit?: string;
        secondary_unit?: string;
        secondary_unit_factor?: string;
        draft?: string;
      };
    },
  ) =>
    request<{
      data: {
        reply: string;
        model?: string;
        provider?: string;
        local_time?: string;
        tool_trace?: { name: string; ok: boolean; error?: string; data?: unknown }[];
        proposals?: Array<Record<string, unknown> & { proposal_id?: string | null }>;
      };
    }>(opts?.onAgentEvent ? '/api/assist/chat/stream' : '/api/assist/chat', {
      method: 'POST',
      signal: opts?.signal,
      silent: opts?.silent,
      onAgentEvent: opts?.onAgentEvent,
      body: JSON.stringify({
        message,
        user_message: opts?.user_message || message,
        task: opts?.task || 'general',
        response_language: getLang(),
        timezone: opts?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Casablanca',
        thread_id: opts?.thread_id || 'live',
        // v234 — images were never sent before: the model could not see them
        images: Array.isArray(opts?.images) ? opts!.images.slice(0, 4) : undefined,
        product: opts?.product,
        page_path: opts?.page_path,
        page_title: opts?.page_title,
        exec_mode: opts?.exec_mode,
        include_reasoning: opts?.include_reasoning === true,
        agent_perm_mode: opts?.agent_perm_mode,
        reasoning_effort: opts?.reasoning_effort,
        use_memory: opts?.use_memory,
        web_search: opts?.web_search,
      }),
    }),
  assistNextActions: () =>
    request<{ data: { items: { priority: number; title: string; detail: string; href?: string }[] } }>(
      '/api/assist/next-actions',
    ),
  assistApprove: (proposal_id: string) =>
    request<{ data: { queued?: boolean; message?: string } }>('/api/assist/approve', {
      method: 'POST',
      body: JSON.stringify({ proposal_id }),
    }),
  /* ── v0.7.7 — Atlas Agent : mémoire / contexte / garde-fous / outils / RAG ── */
  getAgentKnowledge: () =>
    request<{
      data: {
        isAdmin: boolean;
        memory: { id: number; username: string; scope: string; content: string; created_at: string }[];
        context: string;
        guardrails: { id: number; rule: string; active: number; created_at: string }[];
        guardrailsTruncated: boolean;
        docs: { id: number; name: string; chars: number; created_at: string }[];
        tools: { name: string; description: string; enabled: boolean; allowedForRole: boolean }[];
      };
    }>('/api/agent/knowledge'),
  addAgentMemory: (content: string, scope: 'user' | 'org' = 'user') =>
    request<{ data: any }>('/api/agent/knowledge/memory', { method: 'POST', body: JSON.stringify({ content, scope }) }),
  deleteAgentMemory: (id: number) =>
    request<{ success: boolean }>(`/api/agent/knowledge/memory/${id}`, { method: 'DELETE' }),
  setAgentContext: (text: string) =>
    request<{ success: boolean }>('/api/agent/knowledge/context', { method: 'PUT', body: JSON.stringify({ text }) }),
  addAgentGuardrail: (rule: string) =>
    request<{ data: any }>('/api/agent/knowledge/guardrails', { method: 'POST', body: JSON.stringify({ rule }) }),
  setAgentGuardrailActive: (id: number, active: boolean) =>
    request<{ success: boolean }>(`/api/agent/knowledge/guardrails/${id}`, { method: 'PUT', body: JSON.stringify({ active }) }),
  deleteAgentGuardrail: (id: number) =>
    request<{ success: boolean }>(`/api/agent/knowledge/guardrails/${id}`, { method: 'DELETE' }),
  setAgentToolPref: (tool: string, enabled: boolean) =>
    request<{ success: boolean }>('/api/agent/knowledge/tools', { method: 'PUT', body: JSON.stringify({ tool, enabled }) }),
  addAgentDoc: (name: string, content: string) =>
    request<{ data: any }>('/api/agent/knowledge/docs', { method: 'POST', body: JSON.stringify({ name, content }) }),
  deleteAgentDoc: (id: number) =>
    request<{ success: boolean }>(`/api/agent/knowledge/docs/${id}`, { method: 'DELETE' }),
  backupNow: () => request<{ data: { bytes: number | null; r2_keys: number | null; changed_tables: number }; message?: string }>('/api/admin/backup-now', { method: 'POST' }),
  revokePublicToken: (invoiceId: number) =>
    request<{ message?: string }>('/api/admin/revoke-public-token', {
      method: 'POST',
      body: JSON.stringify({ invoice_id: invoiceId }),
    }),
  backupStatus: (signal?: AbortSignal) => request<{ data: {
    has_latest?: boolean;
    uploaded?: string | null;
    size?: number | null;
    last_checked?: string | null;
    cron_status?: 'available' | 'unavailable';
    cron_job?: {
      id: string;
      status: string;
      queued_at: string | null;
      started_at: string | null;
      finished_at: string | null;
      attempts: number;
      skipped: boolean | null;
      snapshot_written: boolean | null;
      bytes: number | null;
      changed_tables: number | null;
      failure_code: BackupFailureCode | null;
      failure_stage: BackupFailureStage | null;
      failure_reason: BackupFailureReason | null;
      failure_detail: BackupFailureDetail | null;
      skip_reason: BackupSkipReason;
    } | null;
  } }>('/api/admin/backup-status', signal ? { signal } : undefined),
  backupHistory: () => request<{ data: BackupRunHistoryRow[]; truncated: boolean; limit: number }>('/api/admin/backup-history', { cache: 'no-store', silent: true }),
  backupList: () => request<{ data: { key: string; size?: number; uploaded?: string | null }[]; total: number; limit: number; truncated: boolean; complete: boolean }>('/api/admin/backups'),
  backupRestoreStatus: (id?: string) =>
    request<{ data: any }>(`/api/admin/backups/restore-status${id ? `?id=${encodeURIComponent(id)}` : ''}`, { silent: true }),
  backupRestore: (body: { key?: string; payload?: any; abk_base64?: string }, backupToken?: string) =>
    request<{ data: any; message?: string }>('/api/admin/backups/restore', {
      method: 'POST',
      headers: backupToken ? { 'X-Admin-Backup-Token': backupToken } : undefined,
      body: JSON.stringify(body),
    }),
  backupRestoreCancel: (id?: string) =>
    request<{ data: any; message?: string }>('/api/admin/backups/restore-cancel', {
      method: 'POST',
      body: JSON.stringify(id ? { id } : {}),
    }),


  getNavBadges: () =>
    request<{
      data: {
        invoices_unpaid: number;
        bills_unpaid: number;
        bills_receive: number;
        products_low: number;
        actions_pending: number;
        quotes_open: number;
      };
    }>('/api/nav-badges', { silent: true }),
  getSettings: (fresh = false) => request<{ data: any }>('/api/settings', fresh ? { cache: 'no-store' } : undefined),
  updateSettings: (body: any) => request('/api/settings', { method: 'PUT', body: JSON.stringify(body) }),

  getProducts: (params?: { q?: string; category?: string; parent_id?: number; include_variants?: boolean; fields?: 'mobile' | 'light' | string; limit?: number; fresh?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.category) qs.set('category', params.category);
    if (params?.parent_id) qs.set('parent_id', String(params.parent_id));
    if (params?.include_variants) qs.set('include_variants', '1');
    if (params?.fields) qs.set('fields', params.fields);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.fresh) qs.set('fresh', '1');
    const q = qs.toString();
    if (params?.fresh) invalidateGetCache('GET:/api/products');
    return request<{ data: any[] }>(`/api/products${q ? `?${q}` : ''}`, params?.fields === 'mobile' || params?.fresh ? { cache: 'no-store' } : undefined);
  },
  getProduct: (id: number) => request<{ data: any }>(`/api/products/${id}`),
  createProduct: (body: any) => request('/api/products', { method: 'POST', body: JSON.stringify(body) }),
  updateProduct: (id: number, body: any) => request(`/api/products/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteProduct: (id: number, confirm_password?: string, opts?: { timedUndo?: boolean }) =>
    request(`/api/products/${id}`, {
      method: 'DELETE',
      body: JSON.stringify(
        opts?.timedUndo || !confirm_password
          ? { confirm_mode: 'timed_undo', session_confirm: true }
          : { confirm_password },
      ),
    }),
  bulkDeleteProducts: (ids: number[], confirm_password?: string, opts?: { timedUndo?: boolean }) =>
    request('/api/products/bulk-delete', {
      method: 'POST',
      body: JSON.stringify(
        opts?.timedUndo || !confirm_password
          ? { ids, confirm_mode: 'timed_undo', session_confirm: true }
          : { ids, confirm_password },
      ),
    }),
  getProductMovements: (id: number, limit = 50, opts?: { full?: boolean; offset?: number }) => {
    const qs = new URLSearchParams();
    qs.set('limit', String(limit));
    if (opts?.full) qs.set('full', '1');
    if (opts?.offset) qs.set('offset', String(opts.offset));
    return request<{ data: any[]; meta?: any }>(`/api/products/${id}/movements?${qs}`);
  },
  /** Global inventory audit log */
  getStockMovements: (params?: { product_id?: number; type?: string; q?: string; limit?: number; offset?: number }) => {
    const qs = new URLSearchParams();
    if (params?.product_id) qs.set('product_id', String(params.product_id));
    if (params?.type) qs.set('type', params.type);
    if (params?.q) qs.set('q', params.q);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.offset) qs.set('offset', String(params.offset));
    const q = qs.toString();
    return request<{ data: any[]; meta?: any }>(`/api/stock/movements${q ? `?${q}` : ''}`);
  },
  adjustStock: (id: number, body: { quantity: number; type?: string; reason?: string; location_id?: number; reference?: string }) =>
    request(`/api/products/${id}/adjust-stock`, { method: 'POST', body: JSON.stringify(body) }),
  createReorderBill: (body?: { product_ids?: number[]; vendor_name?: string }) =>
    request('/api/inventory/reorder/draft-bill', { method: 'POST', body: JSON.stringify(body || {}) }),

  // Variants
  getVariants: (productId: number) => request<{ data: any[]; parent?: any }>(`/api/products/${productId}/variants`),
  createVariant: (productId: number, body: any) =>
    request(`/api/products/${productId}/variants`, { method: 'POST', body: JSON.stringify(body), silent: true }),
  updateVariant: (variantId: number, body: any) =>
    request(`/api/products/variants/${variantId}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteVariant: (variantId: number, body?: any) =>
    request(`/api/products/variants/${variantId}`, { method: 'DELETE', body: JSON.stringify(body || {}), silent: true }),

  // Barcode scan (mobile APK)
  scanBarcode: (code: string) =>
    request<{ data: any }>(`/api/scan/barcode/${encodeURIComponent(code)}`),
  quickProductFromBarcode: (body: any) =>
    request('/api/scan/quick-product', { method: 'POST', body: JSON.stringify(body) }),
  listProductRequests: (status = 'open') =>
    request<{ data: any[] }>(`/api/stock/product-requests?status=${encodeURIComponent(status)}`),
  createProductRequest: (body: { code: string; name?: string; sku?: string; unit?: string; quantity?: number; category?: string; note?: string; photo_data_url?: string }) =>
    request('/api/stock/product-requests', { method: 'POST', body: JSON.stringify(body) }),
  closeProductRequest: (id: number, body: { status: 'done' | 'dismissed'; product_id?: number }) =>
    request(`/api/stock/product-requests/${id}/close`, { method: 'POST', body: JSON.stringify(body) }),

  getClients: () => request<{ data: any[] }>('/api/clients'),
  createClient: (body: any) => request('/api/clients', { method: 'POST', body: JSON.stringify(body) }),
  updateClient: (id: number, body: any) => request(`/api/clients/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteClient: (id: number, confirm_password: string) =>
    request(`/api/clients/${id}`, { method: 'DELETE', body: JSON.stringify({ confirm_password }) }),
  bulkDeleteClients: (ids: number[], confirm_password: string) =>
    request('/api/clients/bulk-delete', { method: 'POST', body: JSON.stringify({ ids, confirm_password }) }),
  importClientsPreview: (rows: any[]) =>
    request<{ data: { rows: any[]; stats: any } }>('/api/clients/import/preview', {
      method: 'POST',
      body: JSON.stringify({ rows }),
    }),
  importClients: (rows: any[]) =>
    request<{ data: any }>('/api/clients/import', {
      method: 'POST',
      body: JSON.stringify({ rows }),
    }),
  getCatalogSettings: () => request<{ data: any }>('/api/catalog/settings'),
  updateCatalogSettings: (body: any) =>
    request('/api/catalog/settings', { method: 'PUT', body: JSON.stringify(body) }),
  getCatalogProducts: () => request<{ data: any[] }>('/api/catalog/products'),
  updateCatalogProduct: (id: number, body: any) =>
    request(`/api/catalog/products/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  getProductImages: (id: number) => request<{ data: any[] }>(`/api/catalog/products/${id}/images`),
  addProductImage: (id: number, body: any) =>
    request(`/api/catalog/products/${id}/images`, { method: 'POST', body: JSON.stringify(body) }),
  updateProductImage: (id: number, imageId: number, body: any) =>
    request(`/api/catalog/products/${id}/images/${imageId}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteProductImage: (id: number, imageId: number) =>
    request(`/api/catalog/products/${id}/images/${imageId}`, { method: 'DELETE' }),

  getVendors: () => request<{ data: any[] }>('/api/vendors'),
  getAlerts: () => request<{ data: any[]; meta?: any }>('/api/alerts'),
  stockReceive: (body: any) => request('/api/stock/receive', { method: 'POST', body: JSON.stringify(body) }),
  stockCount: (body: any) => request('/api/stock/count', { method: 'POST', body: JSON.stringify(body) }),
  getLots: (productId?: number) => request<{ data: any[] }>(`/api/stock/lots${productId ? `?product_id=${productId}` : ''}`),
  setProductLocation: (id: number, location: string) => request(`/api/products/${id}/location`, { method: 'POST', body: JSON.stringify({ location }) }),
  getVendorParts: (vendorId?: number) => request<{ data: any[] }>(`/api/vendors/parts${vendorId ? `?vendor_id=${vendorId}` : ''}`),
  addVendorPart: (body: any) => request('/api/vendors/parts', { method: 'POST', body: JSON.stringify(body) }),
  pipelineAdvance: (id: number, status: string) => request(`/api/invoices/${id}/pipeline`, { method: 'POST', body: JSON.stringify({ status }) }),
  getPipeline: (id: number) => request<{ data: any[] }>(`/api/invoices/${id}/pipeline`),
  getKits: () => request<{ data: any[] }>('/api/kits'),
  createKit: (body: any) => request('/api/kits', { method: 'POST', body: JSON.stringify(body) }),
  assembleKit: (id: number, quantity: number) => request(`/api/kits/${id}/assemble`, { method: 'POST', body: JSON.stringify({ quantity }) }),
  getAlertSettings: () => request<{ data: any[] }>('/api/atlas/alerts'),
  saveAlertSetting: (body: any) => request('/api/atlas/alerts', { method: 'POST', body: JSON.stringify(body) }),
  labelUrl: (id: number) => `/api/products/${id}/label.svg`,
  fetchLabelSvg: async (id: number): Promise<string> => {
    assertNetworkAllowed();
    const token = getToken();
    const fp = await getCachedFingerprint().catch(() => 'none');
    const headers: Record<string, string> = { 'X-Device-Fingerprint': fp };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch(`${getApiBase()}/api/products/${id}/label.svg`, { headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (!text.trim().startsWith('<svg')) throw new Error('Invalid label SVG');
    return text;
  },
  createVendor: (body: any) => request('/api/vendors', { method: 'POST', body: JSON.stringify(body) }),
  updateVendor: (id: number, body: any) => request(`/api/vendors/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteVendor: (id: number, confirm_password: string) =>
    request(`/api/vendors/${id}`, { method: 'DELETE', body: JSON.stringify({ confirm_password }) }),

  getInvoices: (status?: string, opts?: { kind?: string; fresh?: boolean }) => {
    const q = new URLSearchParams();
    if (status) q.set('status', status);
    if (opts?.kind) q.set('kind', opts.kind);
    const qs = q.toString();
    if (opts?.fresh) invalidateGetCache('GET:/api/invoices');
    return request<{ data: any[] }>(qs ? `/api/invoices?${qs}` : '/api/invoices', opts?.fresh ? { cache: 'no-store' } : undefined);
  },
  getInvoice: (id: number) => request<{ data: any }>(`/api/invoices/${id}`),
  createInvoice: (body: any) => {
    const idempotency_key =
      body?.idempotency_key ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `inv-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    return request('/api/invoices', {
      method: 'POST',
      body: JSON.stringify({ ...body, idempotency_key }),
      headers: { 'Idempotency-Key': idempotency_key },
    });
  },
  getIntegrityStatus: () => request<{ data: any }>('/api/integrity/status'),
  runIntegrityRegression: () => request('/api/integrity/regression', { method: 'POST' }),
  /** Phase 5 — accountant month pack (JSON or multi-section CSV) */
  exportMonthPack: (month: string, format: 'json' | 'csv' = 'json') => {
    const qs = new URLSearchParams({ month, format });
    return (async () => {
      assertNetworkAllowed();
      const token = getToken();
      const fp = await getCachedFingerprint();
      const res = await fetch(`${getApiBase()}/api/export/month-pack?${qs}`, {
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'X-Device-Fingerprint': fp || '',
        },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `atlas-pack-${month}.${format === 'csv' ? 'csv' : 'json'}`;
      a.click();
      URL.revokeObjectURL(a.href);
      return { success: true };
    })();
  },
  getPeriodLock: () => request<{ data: any }>('/api/fiscal/period-lock'),
  setPeriodLock: (body: { fiscal_locked_through?: string; clear?: boolean }) =>
    request('/api/fiscal/period-lock', { method: 'PUT', body: JSON.stringify(body) }),
  getAgingReport: () => request<{ data: any }>('/api/reports/aging'),
  getTvaReport: (from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    const s = q.toString();
    return request<{ data: any }>(`/api/reports/tva${s ? `?${s}` : ''}`);
  },
  
  listApiKeys: () => request<{ data: any[] }>('/api/integrations/keys'),
  createApiKey: (body: { name?: string; scopes?: string }) =>
    request('/api/integrations/keys', { method: 'POST', body: JSON.stringify(body) }),
  deleteApiKey: (id: number) => request(`/api/integrations/keys/${id}`, { method: 'DELETE' }),
  listWebhooks: () => request<{ data: any[] }>('/api/webhooks'),
  createWebhook: (body: { url: string; events?: string; secret?: string }) =>
    request('/api/webhooks', { method: 'POST', body: JSON.stringify(body) }),
  deleteWebhook: (id: number) => request(`/api/webhooks/${id}`, { method: 'DELETE' }),
  getCogsReport: (from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    const s = q.toString();
    return request<{ data: any }>(`/api/reports/cogs${s ? `?${s}` : ''}`);
  },
  getReorderList: () => request<{ data: any[] }>('/api/inventory/reorder'),
  getStockLocations: () => request<{ data: any[] }>('/api/inventory/locations'),
  getStockLocationsForProduct: (productId: number) =>
    request<{ data: Array<{ location_id: string; id: number; code: string; name: string; quantity: number; revision: number }> }>(
      `/api/inventory/locations?product_id=${encodeURIComponent(String(productId))}`,
    ),
  postOfflineInventoryOp: (
    body: {
      operation_id: string;
      kind: 'receive' | 'issue' | 'count';
      product_id: number;
      location_id: number;
      quantity_delta?: number;
      counted_quantity?: number;
      observed_quantity?: number;
      observed_revision?: number;
      note?: string;
      client_occurred_at?: string;
    },
    idempotencyKey: string,
  ) =>
    request<{ success: boolean; data: any }>('/api/inventory/offline-operations', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(body),
    }),
  createStockLocation: (body: { code: string; name: string }) =>
    request('/api/inventory/locations', { method: 'POST', body: JSON.stringify(body) }),
  updateStockLocation: (id: number, body: { name?: string; is_default?: boolean; is_active?: boolean }) =>
    request(`/api/inventory/locations/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteStockLocation: (id: number) =>
    request(`/api/inventory/locations/${id}`, { method: 'DELETE' }),
  stockTransfer: (body: any) =>
    request('/api/inventory/transfer', { method: 'POST', body: JSON.stringify(body) }),
  stockCycleCount: (body: any) =>
    request('/api/inventory/cycle-count', { method: 'POST', body: JSON.stringify(body) }),
  getStockValuation: (locationId?: string | number) => {
    const q = locationId !== undefined && locationId !== '' && locationId !== 'all' ? `?location_id=${locationId}` : '';
    return request<{ data: any }>(`/api/inventory/valuation${q}`);
  },
  getProductPlacements: (productId: number) =>
    request<{ data: any }>(`/api/inventory/products/${productId}/placements`),
  getAutoTransferRules: () => request<{ data: any[] }>('/api/inventory/auto-transfer-rules'),
  createAutoTransferRule: (body: any) =>
    request('/api/inventory/auto-transfer-rules', { method: 'POST', body: JSON.stringify(body) }),
  deleteAutoTransferRule: (id: number) =>
    request(`/api/inventory/auto-transfer-rules/${id}`, { method: 'DELETE' }),
  runAutoTransfers: (product_ids?: number[]) =>
    request('/api/inventory/auto-transfer-rules/run', { method: 'POST', body: JSON.stringify({ product_ids }) }),
  getStockReport: (opts?: { location_id?: string | number; group?: string }) => {
    const q = new URLSearchParams();
    if (opts?.location_id !== undefined) q.set('location_id', String(opts.location_id));
    if (opts?.group) q.set('group', opts.group);
    const s = q.toString();
    return request<{ data: any }>(`/api/inventory/stock-report${s ? `?${s}` : ''}`);
  },
  getDeliveryNotes: () => request<{ data: any[] }>('/api/delivery-notes'),
  createDeliveryNote: (body: any) =>
    request('/api/delivery-notes', { method: 'POST', body: JSON.stringify(body) }),
  receiveBill: (id: number, body: any) =>
    request(`/api/bills/${id}/receive`, { method: 'POST', body: JSON.stringify(body) }),
  getBillMatch: (id: number) => request<{ data: any }>(`/api/bills/${id}/match`),
  getBankStatementMatches: (hash: string) => request<{ data: { id: number; row_index: number; expense_id: number; stale: number }[] }>(`/api/bank/statement-matches?statement=${encodeURIComponent(hash)}`),
  saveBankStatementMatch: (body: { statement_hash: string; row_index: number; expense_id: number; date: string; cents: number; currency: string; operation_id: string }) =>
    request('/api/bank/statement-matches', { method: 'POST', body: JSON.stringify(body) }),
  deleteBankStatementMatch: (id: number) => request(`/api/bank/statement-matches/${id}`, { method: 'DELETE' }),
  reconcileBankCsv: (csv: string, opts?: { date_window_days?: number }) =>
    request('/api/bank/reconcile-csv', {
      method: 'POST',
      body: JSON.stringify({ csv, date_window_days: opts?.date_window_days }),
    }),
  validateInvoiceUbl: (id: number) =>
    request<{ data: any; message?: string }>(`/api/invoices/${id}/ubl/validate`),

  ublPrepare: (id: number) =>
    request<{ data: any; message?: string }>(`/api/invoices/${id}/ubl/prepare`, { method: 'POST' }),
  ublClearance: (id: number) =>
    request<{ data: any }>(`/api/invoices/${id}/ubl/clearance`),
  ublSetStatus: (id: number, body: { status: string; external_ref?: string; note?: string }) =>
    request<{ data: any; message?: string }>(`/api/invoices/${id}/ubl/status`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  ublSnapshotUrl: (id: number) => `/api/invoices/${id}/ubl/snapshot`,
  createRemboursement: (body: any) => {
    const idempotency_key =
      body?.idempotency_key ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `wr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    return request('/api/invoices/remboursement', {
      method: 'POST',
      body: JSON.stringify({ ...body, idempotency_key }),
      headers: { 'Idempotency-Key': idempotency_key },
    });
  },
  updateInvoiceStatus: (id: number, body: { status: string; amount_paid?: number; void_reason?: string }) =>
    request(`/api/invoices/${id}/status`, { method: 'PATCH', body: JSON.stringify(body) }),
  sendInvoiceEmail: (id: number, to: string) =>
    request(`/api/invoices/${id}/send-email`, { method: 'POST', body: JSON.stringify({ to }) }),
  deleteInvoice: (id: number, confirm_password: string) =>
    request(`/api/invoices/${id}`, { method: 'DELETE', body: JSON.stringify({ confirm_password }) }),
  convertQuoteToInvoice: (id: number, opts?: { target?: 'invoice' | 'quick_sale' }) =>
    request(`/api/invoices/${id}/convert-quote`, {
      method: 'POST',
      body: JSON.stringify({ target: opts?.target || 'invoice' }),
    }),
  recordInvoicePayment: (
    id: number,
    body: { amount: number; payment_method?: string; payee?: string; note?: string; paid_at?: string; idempotency_key?: string },
  ) => {
    const idempotency_key =
      body?.idempotency_key ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    return request(`/api/invoices/${id}/payments`, {
      method: 'POST',
      body: JSON.stringify({ ...body, idempotency_key }),
      headers: { 'Idempotency-Key': idempotency_key },
    });
  },
  getInvoicePayments: (id: number) =>
    request<{ data: any[] }>(`/api/invoices/${id}/payments`),
  deleteInvoicePayment: (invoiceId: number, paymentId: number, confirm_password: string) =>
    request(`/api/invoices/${invoiceId}/payments/${paymentId}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirm_password }),
    }),

  getBills: (status?: string) =>
    request<{ data: any[] }>(status ? `/api/bills?status=${status}` : '/api/bills'),
  getBill: (id: number) => request<{ data: any }>(`/api/bills/${id}`),
  createBill: (body: any) => {
    const idempotency_key =
      body?.idempotency_key ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `bill-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    return request('/api/bills', {
      method: 'POST',
      body: JSON.stringify({ ...body, idempotency_key }),
      headers: { 'Idempotency-Key': idempotency_key },
    });
  },
  parseBillDocument: (body: { data_url?: string; text?: string; images?: string[] }) =>
    request<{ data: { fields: Record<string, string>; items: any[]; source: string; review_message: string } }>(
      '/api/bills/parse-document',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  updateBillStatus: (id: number, body: { status: string; amount_paid?: number }) =>
    request(`/api/bills/${id}/status`, { method: 'PATCH', body: JSON.stringify(body) }),
  recordBillPayment: (
    id: number,
    body: { amount: number; payment_method?: string; payee?: string; note?: string; paid_at?: string; idempotency_key?: string },
  ) => {
    const idempotency_key =
      body?.idempotency_key ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `billpay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    return request(`/api/bills/${id}/payments`, {
      method: 'POST',
      body: JSON.stringify({ ...body, idempotency_key }),
      headers: { 'Idempotency-Key': idempotency_key },
    });
  },
  getBillPayments: (id: number) => request<{ data: any[] }>(`/api/bills/${id}/payments`),
  deleteBill: (id: number, confirm_password: string) =>
    request(`/api/bills/${id}`, { method: 'DELETE', body: JSON.stringify({ confirm_password }) }),
  bulkDeleteBills: (ids: number[], confirm_password: string) =>
    request('/api/bills/bulk-delete', { method: 'POST', body: JSON.stringify({ ids, confirm_password }) }),

  getReceipts: (opts?: { fresh?: boolean }) => request<{ data: any[] }>('/api/receipts', opts?.fresh ? { cache: 'no-store' } : undefined),
  createReceipt: (body: any) => {
    const idempotency_key =
      body?.idempotency_key ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `rec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    return request('/api/receipts', {
      method: 'POST',
      body: JSON.stringify({ ...body, idempotency_key }),
      headers: { 'Idempotency-Key': idempotency_key },
    });
  },
  deleteReceipt: (id: number, confirm_password: string, cascade_invoice = false) =>
    request(`/api/receipts/${id}`, { method: 'DELETE', body: JSON.stringify({ confirm_password, cascade_invoice }) }),

  getFinanceMonthly: (period?: string) => request<{ data: import('./mobile/financeTypes').FinanceMonthly }>(`/api/admin/finance/monthly${period ? `?${new URLSearchParams({ period })}` : ''}`),
  getFinancePeriod: (period: string) => request<{ data: import('./mobile/financeTypes').FinancePeriod }>(`/api/admin/finance/period?${new URLSearchParams({ period })}`),
  getFinanceStatement: (period: string, page = 1) => request<{ data: import('./mobile/financeTypes').FinanceStatement }>(`/api/admin/finance/statement?${new URLSearchParams({ period, page: String(page), page_size: '50' })}`),
  getExpenses: () => request<{ data: any[] }>('/api/expenses'),
  createExpense: (body: any) => request('/api/expenses', { method: 'POST', body: JSON.stringify(body) }),
  deleteExpense: (id: number, confirm_password: string, cascade_linked = false) =>
    request(`/api/expenses/${id}`, { method: 'DELETE', body: JSON.stringify({ confirm_password, cascade_linked }) }),
  updateInvoice: (id: number, body: any) =>
    request(`/api/invoices/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  updateReceipt: (id: number, body: any) =>
    request(`/api/receipts/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  importExpenses: (rows: any[]) =>
    request('/api/expenses/import', { method: 'POST', body: JSON.stringify({ rows }) }),

  getAdminUsers: () => request<{ data: any }>('/api/admin/users'),
  createAdminUser: (body: any) =>
    request('/api/admin/users', { method: 'POST', body: JSON.stringify(body) }),
  deleteAdminUser: (id: number, confirm_password: string = '') =>
    request(`/api/admin/users/${id}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirm_password, confirm_mode: 'timed_undo', session_confirm: true }),
    }),
  updateAdminUser: (id: number, body: any) =>
    request(`/api/admin/users/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  /** Journal des appels API (owner) — every /api/* call, 30-day retention. */
  getApiLog: (params?: { limit?: number; cursor?: string | null; range?: string; status?: string; q?: string; ip?: string; stats?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.limit != null) qs.set('limit', String(params.limit));
    if (params?.cursor) qs.set('cursor', String(params.cursor));
    if (params?.range) qs.set('range', params.range);
    if (params?.status) qs.set('status', params.status);
    if (params?.q) qs.set('q', params.q);
    if (params?.ip) qs.set('ip', params.ip);
    if (params?.stats) qs.set('stats', '1');
    return request<{ data: any[]; meta?: { limit: number; has_more: boolean; next_cursor: string | null; range: string; stats?: any } }>(`/api/admin/api-log?${qs}`, { silent: true });
  },
  getJournalMode: () => request<{ data: { mode: 'r2' | 'legacy' | 'supabase' } }>('/api/admin/journal-mode', { silent: true }),
  getJournalBufferStatus: () => request<{ data: {
    backend?: 'rivet';
    pending_at_least: number;
    pending_count?: number;
    has_more: boolean;
    scheduled_drain?: string;
    oldest_pending?: string | null;
    config_valid?: boolean;
    last_failure?: { reason: string; at: string | null } | null;
  } }>('/api/admin/journal-buffer-status', { silent: true }),
  listJournalArchive: (day: string, cursor?: string | null, kind: 'api' | 'audit' = 'api') => {
    const qs = new URLSearchParams({ day, kind });
    if (cursor) qs.set('cursor', cursor);
    return request<{ data: string[]; meta: { next_cursor: string | null; mode: string } }>(`/api/admin/journal-archive?${qs}`, { silent: true });
  },
  listJournalArchiveEntries: (day: string, cursor?: string | null, kind: 'api' | 'audit' = 'api') => {
    const qs = new URLSearchParams({ day, kind, include: 'entries' });
    if (cursor) qs.set('cursor', cursor);
    return request<{ data: Array<{ key: string; row: Record<string, any> | null; unreadable: boolean }>; meta: { next_cursor: string | null; mode: string; invalid_count?: number } }>(`/api/admin/journal-archive?${qs}`, { silent: true });
  },
  getJournalArchiveItem: (key: string, kind: 'api' | 'audit' = 'api') => request<{ data: any }>(`/api/admin/journal-archive/item?${new URLSearchParams({ key, kind })}`, { silent: true }),
  /** « Expliquer » — Groq (free tier, cached) explanation of one log line. */
  explainLogLine: (kind: 'audit' | 'api', id: number, language: 'fr' | 'en' | 'ar' = 'fr') =>
    request<{ data: { summary: string; risk: 'normal' | 'à surveiller' | 'suspect'; advice: string; source: string; model?: string; network?: { kind: string; label: string; risky: boolean } } }>(
      '/api/admin/audit/explain',
      { method: 'POST', body: JSON.stringify({ kind, id, language }), headers: { 'Content-Type': 'application/json' } },
    ),
  getAuditLog: (params?: {
    limit?: number;
    cursor?: string | null;
    action?: string;
    username?: string;
    q?: string;
    range?: string;
    stats?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.limit != null) qs.set('limit', String(params.limit));
    if (params?.cursor) qs.set('cursor', String(params.cursor));
    if (params?.action) qs.set('action', params.action);
    if (params?.username) qs.set('username', params.username);
    if (params?.q) qs.set('q', params.q);
    if (params?.range) qs.set('range', params.range);
    if (params?.stats) qs.set('stats', '1');
    const q = qs.toString();
    return request<{
      data: any[];
      meta?: {
        limit: number;
        has_more: boolean;
        next_cursor: string | null;
        cursor: string | null;
        range?: string;
        stats?: {
          total: number;
          unique_actors: number;
          top_actions: { action: string; n: number }[];
          range: string;
          capped?: boolean;
        } | null;
      };
    }>(`/api/admin/audit${q ? `?${q}` : ''}`, { silent: true });
  },
  exportAuditLog: (format: 'csv' | 'json' = 'csv', limit = 500) => {
    const qs = new URLSearchParams({ format, limit: String(limit) });
    if (format === 'json') {
      return request<{ data: any[]; meta?: any }>(`/api/admin/audit/export?${qs}`);
    }
    // CSV: return blob download via fetch with auth
    return (async () => {
      assertNetworkAllowed();
      const token = getToken();
      const res = await fetch(`${getApiBase()}/api/admin/audit/export?${qs}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error || `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      return { success: true };
    })();
  },
  getAgentPermissions: () =>
    request<{ data: { mode: string; tools: string[]; available: string[]; groups?: Record<string, string[]> } }>(
      '/api/admin/agent-permissions',
    ),
  updateAgentPermissions: (body: { mode: string; tools?: string[] }) =>
    request('/api/admin/agent-permissions', { method: 'PUT', body: JSON.stringify(body) }),
  getAdminConfig: () => request<{ data: any }>('/api/admin/config'),
  updateAdminConfig: (body: any) =>
    request('/api/admin/config', { method: 'PUT', body: JSON.stringify(body) }),

  getInvoiceLinks: (id: number) => request<{ data: any }>(`/api/invoices/${id}/links`),
  setReceiptClientSituation: (id: number, enabled: boolean) =>
    request<{ data?: { include_client_situation: number }; message?: string }>(`/api/receipts/${id}/client-situation`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),
  getReceiptLinks: (id: number) => request<{ data: any }>(`/api/receipts/${id}/links`),
  getExpenseLinks: (id: number) => request<{ data: any }>(`/api/expenses/${id}/links`),
  getLedgerReconcile: () => request<{ data: any }>('/api/ledger/reconcile'),
  fixMissingReceipts: (confirm_password: string) =>
    request('/api/ledger/fix-receipts', { method: 'POST', body: JSON.stringify({ confirm_password }) }),
  getAgentPreferences: () => request<{ data: import('../shared/agentPreferences').AgentPreferences }>('/api/agent/preferences', { cache: 'no-store', silent: true }),
  setAgentPreferences: (preferences: import('../shared/agentPreferences').AgentPreferences) => request<{ data: import('../shared/agentPreferences').AgentPreferences }>('/api/agent/preferences', { method: 'PUT', body: JSON.stringify(preferences), silent: true }),
  getMe: () => request<{ data: any }>('/api/auth/me'),
  qrPcSession: () =>
    request<{
      data: { token: string; expires_at: string; expires_in: number; qr_url: string; qr_svg?: string };
    }>('/api/auth/qr/pc-session?format=url', { method: 'POST', body: '{}' }),
  qrPhoneBind: (
    token: string,
    body: { fingerprint: string; user_agent?: string; confirm?: boolean },
  ) =>
    request<{
      data: {
        status: string;
        username?: string;
        role?: string;
        display_name?: string;
        avatar_url?: string;
        message?: string;
        needs_confirm?: boolean;
      };
    }>(`/api/auth/qr/session/${encodeURIComponent(token)}/phone-bind`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  qrLoginCreate: (body?: { username?: string }) =>
    request<{
      data: {
        token: string;
        expires_at: string;
        expires_in: number;
        qr_url: string;
        qr_svg: string;
        username: string;
        role: string;
      };
    }>('/api/auth/qr/session', { method: 'POST', body: JSON.stringify(body || {}) }),
  qrLoginStatus: (token: string) =>
    request<{
      data: {
        status: string;
        username?: string;
        display_name?: string;
        avatar_url?: string;
        role?: string;
        expires_at?: string;
        has_device?: boolean;
        claim_fingerprint?: string;
      };
    }>(`/api/auth/qr/session/${encodeURIComponent(token)}`, { silent: true } as any),
  qrLoginClaim: (token: string, body: { fingerprint: string; user_agent?: string }) =>
    request<{ data: { status: string; username?: string; role?: string; message?: string } }>(
      `/api/auth/qr/session/${encodeURIComponent(token)}/claim`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  qrLoginApprove: (token: string) =>
    request<{ data: { status: string } }>(`/api/auth/qr/session/${encodeURIComponent(token)}/approve`, {
      method: 'POST',
      body: '{}',
    }),
  qrLoginDeny: (token: string) =>
    request<{ data: { status: string } }>(`/api/auth/qr/session/${encodeURIComponent(token)}/deny`, {
      method: 'POST',
      body: '{}',
    }),
  qrLoginComplete: (token: string, body: { fingerprint: string }) =>
    request<{
      data: { token: string; username: string; role: string; trusted_device?: boolean };
    }>(`/api/auth/qr/session/${encodeURIComponent(token)}/complete`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateMe: (body: any) => request('/api/auth/me', { method: 'PATCH', body: JSON.stringify(body) }),

  getAgentSpeech: () => request<{ data: { voices: Record<string, string>; max_chars: number; french_available: boolean; french_mode: 'speechify' | null; self_hosted_french: boolean; models: Array<{ id: string; language: string; label: string; voices: readonly string[] }> } }>('/api/agent/speech', { silent: true }),
  saveAgentSpeech: (body: Record<string, string>) => request<{ data: Record<string, string>; audit_recorded: boolean }>('/api/admin/agent/speech', { method: 'PUT', body: JSON.stringify(body), silent: true }),
  agentSpeech: (body: { text: string; language?: string; voice?: string }) => request<{ data: { audio: string; mime: string; chunks: number; truncated: boolean; language: string; voice: string; self_hosted?: boolean } }>('/api/agent/speech', { method: 'POST', body: JSON.stringify(body), silent: true }),
  getAgentModels: () => request<{ data: { selections: { agent: string; agent_vision: string; identity: string; invoice: string; description: string }; checked_at: string | null; models: Array<{ id: string; agent: boolean; vision: boolean; available: boolean | null }> } }>('/api/admin/agent/models', { silent: true }),
  refreshAgentModels: () => request<{ data: { selections: { agent: string; agent_vision: string; identity: string; invoice: string; description: string }; checked_at: string | null; models: Array<{ id: string; agent: boolean; vision: boolean; available: boolean | null }> } }>('/api/admin/agent/models/refresh', { method: 'POST', silent: true }),
  saveAgentModels: (body: { agent: string; agent_vision: string; identity: string; invoice: string; description: string }) => request<{ data: typeof body; audit_recorded: boolean }>('/api/admin/agent/models', { method: 'PUT', body: JSON.stringify(body), silent: true }),
  translateCatalogNames: (body: { language: string; target: string; name: string }) => request<{ data: { target: string; name: string; provider?: 'mymemory' | 'google' | 'source'; fallback?: boolean } }>('/api/catalog/translate', { method: 'POST', body: JSON.stringify(body), silent: true }),
  getCategories: () => request<{ data: any[] }>('/api/categories'),
  createCategory: (body: any, options?: { silent?: boolean }) => request('/api/categories', { method: 'POST', body: JSON.stringify(body), silent: options?.silent }),
  updateCategory: (id: number, body: any) =>
    request(`/api/categories/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteCategory: (id: number | string | null, confirm_password: string = '', name?: string) =>
    request(`/api/categories/${id || 'by-name'}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirm_password, name, confirm_mode: 'timed_undo', session_confirm: true }),
    }),

  getUnits: () => request<{ data: any[] }>('/api/units'),
  createUnit: (body: any, options?: { silent?: boolean }) => request('/api/units', { method: 'POST', body: JSON.stringify(body), silent: options?.silent }),
  updateUnit: (id: number, body: any) =>
    request(`/api/units/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteUnit: (id: number | string | null, confirm_password: string = '', name?: string) =>
    request(`/api/units/${id || 'by-name'}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirm_password, name, confirm_mode: 'timed_undo', session_confirm: true }),
    }),

  // Mobile floor → PC handoffs (shared D1)
  listMobileActions: (params?: { status?: string; limit?: number; compact?: boolean; noStore?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.compact !== false) qs.set('compact', '1');
    const q = qs.toString();
    return request<{ data: any[] }>(`/api/mobile-actions${q ? `?${q}` : ''}`, params?.noStore ? { cache: 'no-store' } : undefined);
  },
  getMobileAction: (id: number) => request<{ data: any }>(`/api/mobile-actions/${id}`),
  createMobileAction: (body: {
    type: 'scan' | 'stock_check' | 'new_product' | 'invoice' | string;
    title: string;
    detail?: string;
    barcode?: string;
    product_id?: number;
    meta?: Record<string, unknown>;
    created_by?: string;
    source?: 'android' | 'web' | 'mobile' | string;
  }) => request('/api/mobile-actions', {
    method: 'POST',
    body: JSON.stringify({ source: 'android', ...body }),
  }),
  completeMobileAction: (
    id: number,
    body?: {
      completed_by?: string;
      apply_stock?: boolean;
      product_id?: number;
      proposed_stock?: number;
    }
  ) => request(`/api/mobile-actions/${id}/complete`, { method: 'POST', body: JSON.stringify(body || {}) }),
  rejectMobileAction: (id: number, reason: string) =>
    request(`/api/mobile-actions/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  cycleCountBatch: (body: {
    lines: { product_id: number; counted_qty: number }[];
    note?: string;
    apply?: boolean;
  }) => request('/api/inventory/cycle-count/batch', { method: 'POST', body: JSON.stringify(body) }),
  getMobileActionStats: (noStore = false) => request<{ data: { pending: number; today: number } }>('/api/mobile-actions/stats', noStore ? { cache: 'no-store' } : undefined),

  /** Thermal ESC/POS ticket — download bytes for printer bridge */
  registerPushToken: (body: { token: string; platform?: string }) =>
    request('/api/push/register', { method: 'POST', body: JSON.stringify(body) }),
  thermalPrintUrl: (invoiceId: number, width: 32 | 48 = 32) =>
    `/api/print/thermal/${invoiceId}?width=${width}`,

  /** v260 — crash & user reports → GitHub issues (docs/reports-github.md) */
  submitUserReport: (body: { kind: string; message: string; contact?: string; page?: string; version?: string }) =>
    // `platform` routes the GitHub issue: Capacitor shell → android repo,
    // browser / desktop → web repo (separate tokens, see docs/reports-github.md).
    request<{ data: { reference: string; issue_url: string | null; already_reported: boolean; issue_status: 'open' | 'closed' | null } }>('/api/reports', { method: 'POST', body: JSON.stringify({ ...body, platform: isNativeApp() ? 'android' : 'web' }) }),
  getGithubTokenStatus: () =>
    request<{ data: GithubReportsStatus }>('/api/admin/github-token'),
  saveGithubToken: (body: { token: string; repo?: string; channel?: ReportChannel }) =>
    request<{ data: { configured: boolean; login?: string | null; repo?: string; channel?: ReportChannel } }>('/api/admin/github-token', { method: 'PUT', body: JSON.stringify(body) }),
  listReports: (limit = 25) =>
    request<{ data: { crashes: any[]; user_reports: any[]; pending: number; pending_by_channel?: Record<ReportChannel, number> } }>(`/api/admin/reports?limit=${limit}`),
  retryReports: () =>
    request<{ data: { crashes: number; user_reports: number; skipped: boolean; more?: boolean; by_channel?: Record<ReportChannel, { crashes: number; user_reports: number; configured: boolean; repo: string }> } }>('/api/admin/reports/retry', { method: 'POST', body: '{}' }),

  // Part 2 — cash shifts + X/Z-report
  listCashShifts: (params?: { till_id?: string; status?: 'open' | 'closed' }) => {
    const q = new URLSearchParams();
    if (params?.till_id) q.set('till_id', params.till_id);
    if (params?.status) q.set('status', params.status);
    const s = q.toString();
    return request<{ data: any[] }>(`/api/cash-shifts${s ? `?${s}` : ''}`);
  },
  openCashShift: (body: { till_id?: string; opening_float: number; notes?: string }) =>
    request<{ data: any }>('/api/cash-shifts/open', { method: 'POST', body: JSON.stringify(body) }),
  getCashShift: (id: number) =>
    request<{ data: any }>(`/api/cash-shifts/${id}`),
  addCashShiftMovement: (id: number, body: { direction: 'in' | 'out'; payment_method?: string; amount: number; reference?: string; label?: string }) =>
    request<{ data: any }>(`/api/cash-shifts/${id}/movements`, { method: 'POST', body: JSON.stringify(body) }),
  closeCashShift: (id: number, body: { counted_amount?: number; denominations?: Record<string, number>; counted_by_method?: Record<string, number>; notes?: string }) =>
    request<{ data: any }>(`/api/cash-shifts/${id}/close`, { method: 'POST', body: JSON.stringify(body) }),
  cashShiftReportUrl: (id: number, kind: 'x' | 'z', reprint = false) =>
    `/api/cash-shifts/${id}/${kind}-report${reprint ? '?reprint=1' : ''}`,

  // Part 3 — attendance (pointage)
  attendanceBadgeCheck: (body: { badge_code: string; action?: 'auto' | 'in' | 'out'; date?: string; time?: string }) =>
    request<{ data: any }>('/api/attendance/badge-check', { method: 'POST', body: JSON.stringify(body) }),
  attendanceSelfCheck: (body: { employee_id: number; action: 'in' | 'out'; source?: 'mobile' | 'manual' | 'badge' }) =>
    request<{ data: any }>('/api/attendance/self-check', { method: 'POST', body: JSON.stringify(body) }),
  getMonthlyAttendance: (params?: { month?: string; employee_id?: number | string }) => {
    const q = new URLSearchParams();
    if (params?.month) q.set('month', params.month);
    if (params?.employee_id) q.set('employee_id', String(params.employee_id));
    const s = q.toString();
    return request<{ data: any }>(`/api/attendance/monthly${s ? `?${s}` : ''}`);
  },

  // Part 4 — Moroccan payroll (CNSS / AMO / IGR)
  getPayrollSettings: () => request<{ data: any }>('/api/payroll/settings'),
  updatePayrollSettings: (body: any) =>
    request<{ data: any }>('/api/payroll/settings', { method: 'PUT', body: JSON.stringify(body) }),
  listPayrollRuns: () => request<{ data: any[] }>('/api/payroll/runs'),
  createPayrollRun: (body: { period_month: string; run_kind?: 'regular' | 'corrective'; corrects_run_id?: number; notes?: string }) =>
    request<{ data: any }>('/api/payroll/runs', { method: 'POST', body: JSON.stringify(body) }),
  getPayrollRun: (id: number) => request<{ data: any }>(`/api/payroll/runs/${id}`),
  updatePayrollLine: (runId: number, lineId: number, body: any) =>
    request<{ data: any }>(`/api/payroll/runs/${runId}/lines/${lineId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  closePayrollRun: (id: number) =>
    request<{ data: any }>(`/api/payroll/runs/${id}/close`, { method: 'POST', body: '{}' }),
  payrollBulletinUrl: (runId: number, lineId: number) =>
    `/api/payroll/runs/${runId}/lines/${lineId}/bulletin`,
  payrollDeclarationUrl: (runId: number, format: 'csv' | 'xls' = 'csv') =>
    `/api/payroll/runs/${runId}/declaration?format=${format}`,

  // Part 5 — FEC accounting export & chart of accounts (owner-only)
  getAccountingAccounts: () => request<{ data: any[] }>('/api/accounting/accounts'),
  updateAccountingAccounts: (accounts: { account_key: string; code: string; label: string }[]) =>
    request<{ data: any[] }>('/api/accounting/accounts', { method: 'PUT', body: JSON.stringify({ accounts }) }),
  previewFecExport: (from: string, to: string) =>
    request<{ data: any }>(`/api/accounting/fec/preview?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  fecExportUrl: (from: string, to: string) =>
    `/api/accounting/fec/export?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,

  // Part 6 — unpaid invoice dunning
  getDunningSettings: () => request<{ data: any }>('/api/dunning/settings'),
  updateDunningSettings: (body: any) =>
    request<{ data: any }>('/api/dunning/settings', { method: 'PUT', body: JSON.stringify(body) }),
  getInvoiceDunning: (invoiceId: number) =>
    request<{ data: any }>(`/api/dunning/invoices/${invoiceId}`),
  setInvoiceDunningPause: (invoiceId: number, paused: boolean, reason?: string) =>
    request<{ data: any }>(`/api/dunning/invoices/${invoiceId}/pause`, {
      method: 'POST',
      body: JSON.stringify({ paused, reason }),
    }),
  sendInvoiceDunning: (invoiceId: number, body: { channel: 'email' | 'whatsapp'; stage?: string }) =>
    request<{ data: any }>(`/api/dunning/invoices/${invoiceId}/send`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  runDunningNow: (body?: { today?: string; force?: boolean }) =>
    request<{ data: any }>('/api/dunning/run-now', { method: 'POST', body: JSON.stringify(body || {}) }),

  // Part 7 — DGI e-invoicing clearance
  getDgiClearance: (invoiceId: number) =>
    request<{ data: any }>(`/api/invoices/${invoiceId}/dgi`),
  prepareDgiUbl: (invoiceId: number) =>
    request<{ data: any }>(`/api/invoices/${invoiceId}/dgi/prepare`, { method: 'POST', body: JSON.stringify({}) }),
  submitDgiInvoice: (invoiceId: number) =>
    request<{ data: any }>(`/api/invoices/${invoiceId}/dgi/submit`, { method: 'POST', body: JSON.stringify({}) }),
  retryDgiInvoice: (invoiceId: number) =>
    request<{ data: any }>(`/api/invoices/${invoiceId}/dgi/retry`, { method: 'POST', body: JSON.stringify({}) }),
  dgiArchiveUrl: (invoiceId: number, kind: 'xml' | 'pdf' = 'xml') =>
    `/api/invoices/${invoiceId}/dgi/archive?kind=${kind}`,
};
