import { getCachedFingerprint } from './fingerprint';
import { getApiBase } from './config';
import { invalidateGetCache } from './lib/perf';
import { clearDemoSession, isDemoToken } from './lib/demoSession';
import { clearDemoAgentCache } from './lib/demoAgentCache';
import {
  desktopLogout,
  getDesktopBootstrapSession,
  getDesktopBridge,
  type DesktopSessionState,
} from './lib/desktopBridge';

const TOKEN_KEY = 'stock_auth_token';
const SESSION_IP_KEY = 'stock_session_ip';
const ROLE_KEY = 'stock_role';
const USER_KEY = 'stock_auth_user';
const DISPLAY_NAME_KEY = 'stock_display_name';
let sessionRevision = 0;

// Avatar URL lives in memory only (never in DOM storage): it is refreshed
// from the API via setProfileCache(), so no DOM-storage text can ever flow
// into an <img> src (CodeQL js/dom-text-reinterpreted-as-html).
let memoryAvatarUrl = '';

// Desktop (WebView) sessions live only in memory. The native host keeps the
// real token in the OS vault and exposes a token-free SessionState.
type AuthenticatedDesktopSession = Extract<DesktopSessionState, { state: 'authenticated' }>;
let desktopSession: AuthenticatedDesktopSession | null = null;
const DESKTOP_LOGOUT_TIMEOUT_MS = 3000;

/** Apply the token-free session from the desktop host; null clears it. */
export function applyDesktopSession(session: DesktopSessionState | null) {
  sessionRevision++;
  const next = session && session.state === 'authenticated' ? session : null;
  const previousUser = desktopSession?.username || '';
  desktopSession = next ? { ...next } : null;
  if (next) {
    // A desktop login replaces any web session; never keep a raw token.
    clearDemoAgentCache(getToken());
    try { localStorage.removeItem('atlas_demo_return_session_v1'); } catch { /* */ }
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(SESSION_IP_KEY);
    localStorage.removeItem(ROLE_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(DISPLAY_NAME_KEY);
    memoryAvatarUrl = '';
    clearDemoSession();
    invalidateGetCache();
    if (previousUser.toLowerCase() !== next.username.toLowerCase()) {
      try { window.dispatchEvent(new CustomEvent('atlas-avatar-changed')); } catch { /* */ }
    }
    try { window.dispatchEvent(new CustomEvent('atlas-profile-changed')); } catch { /* */ }
  } else {
    invalidateGetCache();
  }
}

function initializeDesktopSession() {
  if (!getDesktopBridge()) return;
  try {
    // Never migrate or keep a raw web bearer token when running in the desktop shell.
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(SESSION_IP_KEY);
  } catch { /* storage unavailable */ }
  const bootstrap = getDesktopBootstrapSession();
  if (bootstrap?.state === 'authenticated') applyDesktopSession(bootstrap);
}

initializeDesktopSession();

/** Sign out: ask the desktop host to clear its vault session, then clear UI state. */
export async function logoutSession(): Promise<void> {
  if (typeof window !== 'undefined' && getDesktopBridge()) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        desktopLogout().catch(() => undefined),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, DESKTOP_LOGOUT_TIMEOUT_MS); }),
      ]);
    } catch { /* desktop sign-out is best effort */ }
    finally { if (timer !== undefined) clearTimeout(timer); }
  }
  clearToken();
}

export function sanitizeAvatarUrl(raw: string | null | undefined): string {
  const value = String(raw || '').trim();
  if (!value) return '';

  // Allow common safe image data URLs produced by client-side crop/upload flow.
  if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(value)) {
    return value;
  }

  // Server-side default monogram avatars are URL-encoded SVG data URIs —
  // safe in <img> context (no script execution), so let them through.
  if (/^data:image\/svg\+xml;(?:charset=utf-8,|base64,)/i.test(value)) {
    return value;
  }

  const isAllowedImagePath = (path: string): boolean => {
    return /\.(?:png|jpe?g|webp|gif|avif|svg)$/i.test(path);
  };

  // Allow same-origin relative image paths only.
  if (value.startsWith('/') || value.startsWith('./') || value.startsWith('../')) {
    if (/[<>"'`\\\s]/.test(value)) return '';
    const cleanPath = value.split('#')[0].split('?')[0];
    if (!isAllowedImagePath(cleanPath)) return '';
    return value;
  }

  // Allow only http(s) absolute image URLs.
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    if (!isAllowedImagePath(u.pathname)) return '';
    return u.toString();
  } catch {
    // Invalid URL -> reject.
  }

  return '';
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string, ip?: string, username?: string, role?: string) {
  if (getDesktopBridge()) {
    // The desktop bridge never gives JavaScript the real token. Keep only the
    // non-secret profile projection.
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(SESSION_IP_KEY);
      if (username) localStorage.setItem(USER_KEY, username.trim().toLowerCase());
      if (role) localStorage.setItem(ROLE_KEY, role);
    } catch { /* storage unavailable */ }
    return;
  }
  sessionRevision++;
  desktopSession = null;
  const previous = getToken();
  const priorUser = localStorage.getItem(USER_KEY) || '';
  if (username && priorUser.toLowerCase() !== username.trim().toLowerCase()) {
    localStorage.removeItem(DISPLAY_NAME_KEY);
    memoryAvatarUrl = '';
    try { window.dispatchEvent(new CustomEvent('atlas-avatar-changed')); } catch { /* */ }
  }
  if (previous !== token) clearDemoAgentCache(previous);
  localStorage.setItem(TOKEN_KEY, token);
  if (ip) localStorage.setItem(SESSION_IP_KEY, ip);
  if (username) localStorage.setItem(USER_KEY, username);
  if (role) localStorage.setItem(ROLE_KEY, role);
  // Demo sandbox tokens expire after 15 minutes without activity: never keep
  // them in the account switcher; leave demo mode when a real session starts.
  if (isDemoToken(token)) return;
  try { localStorage.removeItem('atlas_demo_return_session_v1'); } catch { /* */ }
  clearDemoSession();
  // v0.7.5 — switch de comptes façon app Android : chaque session réussie est
  // conservée (token + profil) pour pouvoir basculer sans se re-authentifier.
  if (username && token) upsertSavedAccount({ username, role, token });
}

/* ── v0.7.5 — comptes enregistrés (switch web, même modèle que l'app Android) ── */
const ACCOUNTS_KEY = 'atlas_saved_accounts';
export type SavedAccount = {
  username: string;
  role: string;
  display_name: string;
  avatar_url: string;
  token: string;
  saved_at: number;
};
export function listSavedAccounts(): SavedAccount[] {
  if (getDesktopBridge()) return [];
  try {
    const raw = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((a) => a && typeof a.token === 'string' && !!a.token && typeof a.username === 'string' && !!a.username.trim()) : [];
  } catch { return []; }
}
function upsertSavedAccount(a: { username: string; role?: string; token: string }) {
  if (getDesktopBridge()) return;
  try {
    const u = String(a.username).trim().toLowerCase();
    const existing = listSavedAccounts();
    const old = existing.find((x) => x.username.toLowerCase() === u);
    const list = existing.filter((x) => x.username.toLowerCase() !== u);
    list.unshift({
      username: u,
      role: a.role || old?.role || 'user',
      // Never attach the previous account's in-memory profile to a new login.
      display_name: old?.display_name || u,
      avatar_url: old?.avatar_url || '',
      token: a.token,
      saved_at: Date.now(),
    });
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list.slice(0, 6)));
  } catch { /* */ }
}
export function switchSavedAccount(username: string): boolean {
  const e = listSavedAccounts().find((x) => x.username.toLowerCase() === String(username).toLowerCase());
  if (!e) return false;
  setToken(e.token, undefined, e.username, e.role);
  localStorage.setItem(DISPLAY_NAME_KEY, e.username);
  // Saved storage is not a trusted source for profile images; reload it from /me.
  memoryAvatarUrl = '';
  try { window.dispatchEvent(new CustomEvent('atlas-profile-changed')); } catch { /* */ }
  window.location.assign('/');
  return true;
}

export function getUsername(): string {
  return desktopSession?.username || localStorage.getItem(USER_KEY) || 'admin';
}

export function getDisplayName(): string {
  const desktopName = desktopSession ? (desktopSession.display_name || desktopSession.username) : '';
  return desktopName || localStorage.getItem(DISPLAY_NAME_KEY) || getUsername();
}

export function getAvatarUrl(): string {
  return memoryAvatarUrl;
}

/**
 * Gate for ephemeral preview URLs: object URLs created by this app
 * (blob:), plain base64 image data URLs, or whitelisted http(s) images.
 */
export function sanitizePreviewUrl(raw: string | null | undefined): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  // Full-string, end-anchored blob URL shape produced by URL.createObjectURL
  // (blob:<scheme>://<host>/<uuid>): character classes that cannot match any
  // HTML meta-character, so CodeQL accepts the guarded value as sanitized
  // (js/dom-text-reinterpreted-as-html).
  if (/^blob:https?:\/\/[A-Za-z0-9.:-]+\/[A-Za-z0-9-]+$/i.test(value)) return value;
  return sanitizeImageDataUrl(value) || sanitizeAvatarUrl(value);
}

/**
 * Whitelist gate for client-side image previews (FileReader data URLs).
 * Only plain base64 image data URLs pass; anything else becomes ''.
 * CodeQL: validated values stop the DOM-text -> HTML-sink taint flow.
 */
export function sanitizeImageDataUrl(raw: string | null | undefined): string {
  const value = String(raw || '').trim();
  if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value)) return value;
  return '';
}

/**
 * Whether a sanitized avatar URL is cached. Returns a plain boolean on
 * purpose: callers branch on it without ever carrying the URL text into
 * markup (see AvatarImage, which assigns src imperatively).
 */
export function hasAvatarUrl(): boolean {
  return getAvatarUrl() !== '';
}

/** Cache profile fields used in sidebar / phone avatar (local only). */
export function setProfileCache(partial: {
  display_name?: string | null;
  avatar_url?: string | null;
  username?: string | null;
  role?: string | null;
}) {
  if (partial.display_name != null) {
    localStorage.setItem(DISPLAY_NAME_KEY, String(partial.display_name).trim());
  }
  if (partial.avatar_url != null) {
    const nextAvatar = sanitizeAvatarUrl(partial.avatar_url);
    if (nextAvatar !== memoryAvatarUrl) {
      memoryAvatarUrl = nextAvatar;
      // Lets the avatar blob cache drop stale entries + prefetch the new one
      // without auth.ts importing it (no cycle). Only on a real change: every
      // profile refresh used to fire it, which revoked the blob on screen and
      // left the avatar blank or slow to come back.
      try { window.dispatchEvent(new CustomEvent('atlas-avatar-changed')); } catch { /* */ }
    }
  }
  if (partial.username) localStorage.setItem(USER_KEY, String(partial.username));
  if (partial.role) localStorage.setItem(ROLE_KEY, String(partial.role));
  try {
    const username = localStorage.getItem(USER_KEY) || '';
    const token = getToken();
    const accounts = listSavedAccounts();
    const current = accounts.find(a => a.username.toLowerCase() === username.toLowerCase() && a.token === token);
    if (current && (partial.display_name != null || partial.role)) {
      if (partial.display_name != null) current.display_name = String(partial.display_name).trim() || username;
      if (partial.role) current.role = String(partial.role);
      localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
    }
  } catch { /* storage unavailable */ }
  // Shells re-render as soon as the profile lands (refresh: avatar shows
  // without waiting for any click).
  try { window.dispatchEvent(new CustomEvent('atlas-profile-changed')); } catch { /* */ }
}

export function getDisplayInitials(): string {
  const name = (getDisplayName() || getUsername() || '').trim();
  if (!name) return 'A';
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  // Single token: use first letter only for long labels (e.g. "Administrateur" → "A" not "AD")
  if (parts[0].length > 3) return parts[0][0].toUpperCase();
  return parts[0].slice(0, 2).toUpperCase();
}

export function clearToken() {
  sessionRevision++;
  desktopSession = null;
  try { localStorage.removeItem('atlas_demo_return_session_v1'); } catch { /* */ }
  // Session drafts can contain private text and attachments. Clear them when
  // logging out, without touching unrelated browser session data.
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith('atlas-agent-composer-v1:')) sessionStorage.removeItem(key);
    }
  } catch { /* storage unavailable */ }
  clearDemoAgentCache(getToken());
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(SESSION_IP_KEY);
  localStorage.removeItem(ROLE_KEY);
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(DISPLAY_NAME_KEY);
  memoryAvatarUrl = '';
  clearDemoSession();
  try { window.dispatchEvent(new CustomEvent('atlas-profile-changed')); } catch { /* */ }
}

/** Await the desktop bridge logout before clearing local state and navigating. */
export async function clearTokenAndLogout(): Promise<void> {
  await logoutSession();
}

export function isLoggedIn(): boolean {
  return !!getToken() || !!desktopSession;
}

type RoleRefreshResult = 'updated' | 'invalid' | 'unavailable' | 'switched';
type RoleFlight = { promise: Promise<RoleRefreshResult>; subscribers: Set<symbol> };
const roleRefreshes = new Map<string, RoleFlight>();
const roleTransitions = new Map<string, string>();

export function getRefreshedTokenFor(token: string): string | null {
  const next = roleTransitions.get(token);
  return next && getToken() === next ? next : null;
}

/** Deduplicate exchanges while applying their result only for live subscribers. */
export function refreshSessionRole(token: string, fingerprint: string, signal?: AbortSignal): Promise<RoleRefreshResult> {
  if (getDesktopBridge()) return Promise.resolve('unavailable');
  if (signal?.aborted) return Promise.resolve('switched');
  if (getToken() !== token) return Promise.resolve(roleTransitions.get(token) === getToken() ? 'updated' : 'switched');
  const base = getApiBase();
  const revision = sessionRevision;
  const key = `${base}\n${revision}\n${token}`;
  let flight = roleRefreshes.get(key);
  if (!flight) {
    const subscribers = new Set<symbol>();
    const current = () => subscribers.size > 0 && getToken() === token && getApiBase() === base && sessionRevision === revision;
    const promise: Promise<RoleRefreshResult> = (async () => {
      try {
        const res = await fetch(`${base}/api/auth/role-refresh`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Device-Fingerprint': fingerprint || 'none' },
        });
        if (!current()) return 'switched';
        if (res.status === 401) return 'invalid';
        if (!res.ok) return 'unavailable';
        const body: any = await res.json();
        const data = body?.data;
        if (!body?.success || typeof data?.token !== 'string' || !data.token || data.username !== getUsername() || !['owner', 'admin', 'secretaire', 'stock', 'user'].includes(data.role)) return 'unavailable';
        if (!current()) return 'switched';
        roleTransitions.clear();
        roleTransitions.set(token, data.token);
        setToken(data.token, undefined, data.username, data.role);
        invalidateGetCache();
        setProfileCache({ username: data.username, role: data.role });
        return 'updated';
      } catch { return 'unavailable'; }
    })().finally(() => { roleRefreshes.delete(key); });
    flight = { promise, subscribers };
    roleRefreshes.set(key, flight);
  }
  const active = flight;
  const subscriber = Symbol();
  active.subscribers.add(subscriber);
  return new Promise(resolve => {
    let finished = false;
    const finish = (result: RoleRefreshResult) => {
      if (finished) return;
      finished = true;
      active.subscribers.delete(subscriber);
      signal?.removeEventListener('abort', abort);
      resolve(result);
    };
    const abort = () => finish('switched');
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    active.promise.then(finish);
  });
}

export type SessionCheckResult = 'ready' | 'invalid' | 'unavailable' | 'switched';

export function startSessionGuard(onInitialCheck?: (result: SessionCheckResult) => void): () => void {
  let stopped = false;
  const controller = new AbortController();

  const check = async (): Promise<SessionCheckResult> => {
    if (stopped || controller.signal.aborted) return 'switched';
    const token = getToken();
    if (!token) return desktopSession ? 'ready' : 'invalid';
    let revision = sessionRevision;
    const base = getApiBase();
    const currentSession = (expected: string) => !stopped && !controller.signal.aborted && getToken() === expected && sessionRevision === revision && getApiBase() === base;
    try {
      const fp = await Promise.race([
        getCachedFingerprint().catch(() => 'none'),
        new Promise<string>((r) => setTimeout(() => r('none'), 2500)),
      ]);
      if (!currentSession(token)) return 'switched';
      let res = await fetch(`${base}/api/auth/me`, {
        signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, 'X-Device-Fingerprint': fp || 'none' },
      });
      let data: any = await res.json().catch(() => ({}));
      if (!currentSession(token)) return 'switched';
      if (res.status === 409 && data.code === 'ROLE_CHANGED') {
        const refresh = await refreshSessionRole(token, fp, controller.signal);
        if (stopped || controller.signal.aborted || refresh === 'switched') return 'switched';
        if (refresh === 'unavailable') return 'unavailable';
        if (refresh === 'invalid') {
          if (!currentSession(token)) return 'switched';
          clearToken();
          if (!window.location.pathname.includes('/login')) window.location.href = '/login?reason=UNAUTHORIZED';
          return 'invalid';
        }
        const current = getRefreshedTokenFor(token);
        if (!current || getApiBase() !== base) return 'switched';
        revision = sessionRevision;
        res = await fetch(`${base}/api/auth/me`, { signal: controller.signal, headers: { Authorization: `Bearer ${current}`, 'X-Device-Fingerprint': fp || 'none' } });
        data = await res.json().catch(() => ({}));
        if (!currentSession(current)) return 'switched';
      }
      if (res.status === 401) {
        const code = isDemoToken(token) ? 'DEMO_EXPIRED' : (data.code || 'UNAUTHORIZED');
        clearToken();
        if (!window.location.pathname.includes('/login')) {
          window.location.href = '/login?reason=' + encodeURIComponent(code);
        }
        return 'invalid';
      } else if (res.ok) {
        const m = data?.data || data || {};
        // v0.7.7 — le refresh /me doit AUSSI rafraîchir l'UI : on compare avant/après
        // et on passe par setProfileCache (dispatch atlas-profile-changed + avatar)
        // pour que la topbar / le menu compte affichent les vraies données.
        const prevU = localStorage.getItem(USER_KEY) || '';
        const prevR = localStorage.getItem(ROLE_KEY) || '';
        const prevN = localStorage.getItem(DISPLAY_NAME_KEY) || '';
        const prevA = memoryAvatarUrl || '';
        const nextU = m.username ? String(m.username) : prevU;
        const nextR = m.role ? String(m.role) : prevR;
        const nextN = m.display_name != null ? String(m.display_name) : prevN;
        const nextA = m.avatar_url != null ? sanitizeAvatarUrl(m.avatar_url) : prevA;
        if (prevU !== nextU || prevR !== nextR || prevN !== nextN || prevA !== nextA) {
          setProfileCache({
            username: nextU || null,
            role: nextR || null,
            display_name: nextN,
            avatar_url: nextA,
          });
        }
        return 'ready';
      }
      return 'unavailable';
    } catch {
      return controller.signal.aborted && stopped ? 'switched' : 'unavailable';
    }
  };

  let firstCheck = true;
  let pending = false;
  let lastCheckAt = 0;
  const checkIfDue = (force = false) => {
    const now = Date.now();
    if (pending || (!force && now - lastCheckAt < 15_000)) return;
    lastCheckAt = now;
    pending = true;
    const initial = firstCheck;
    firstCheck = false;
    // Bound startup without letting a late response publish stale session data.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = check();
    const bounded = initial ? Promise.race([work, new Promise<SessionCheckResult>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve('unavailable'); }, 12_000);
    })]) : work;
    void bounded.then(result => { if (initial && !stopped) onInitialCheck?.(result); }).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
      pending = false;
    });
  };

  checkIfDue(true);
  const interval = window.setInterval(() => {
    if (document.visibilityState === 'visible') checkIfDue();
  }, 60_000);
  const onFocus = () => checkIfDue();
  window.addEventListener('focus', onFocus);
  const onVisibility = () => { if (document.visibilityState === 'visible') checkIfDue(); };
  document.addEventListener('visibilitychange', onVisibility);

  return () => {
    stopped = true;
    controller.abort();
    window.clearInterval(interval);
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

export function getRole(): string {
  return desktopSession?.role || localStorage.getItem(ROLE_KEY) || 'user';
}


/** Floor scan / products list (includes magasinier). */
export function canManageStock(): boolean {
  const r = getRole();
  return r === 'owner' || r === 'admin' || r === 'secretaire' || r === 'stock';
}

/**
 * Ops stock (InventoryOps web): locations, transfers UI, valuation rules.
 * Owner / admin / secrétaire only — not stock or generic user.
 */
export function canAccessInventoryOps(): boolean {
  const r = getRole();
  return r === 'owner' || r === 'admin' || r === 'secretaire';
}

/** Magasinier: scan + produits, pas de caisse ni argent */
export function isStockRole(): boolean {
  return getRole() === 'stock';
}

/** Vente / factures / argent */
export function canSell(): boolean {
  const r = getRole();
  return r === 'owner' || r === 'admin' || r === 'secretaire';
}

export function canOfficeWork(): boolean {
  const r = getRole();
  return r === 'owner' || r === 'admin' || r === 'secretaire';
}


/** Server / users / audit — principal admin (owner) only. Legacy role 'admin' treated as owner for access. */
export function canAccessAdminSettings(): boolean {
  const r = getRole();
  return r === 'owner' || r === 'admin';
}

/** Payroll CNSS / AMO / IGR — owner and admin only (matches /api/payroll/*). */
export function canManagePayroll(): boolean {
  return canAccessAdminSettings();
}

/** Company / legal / banking / warehouse settings — office roles only */
export function canAccessCompanySettings(): boolean {
  const r = getRole();
  return r === 'owner' || r === 'admin' || r === 'secretaire';
}

/** Any logged-in user may open Settings (profile at minimum). */
export function canAccessSettings(): boolean {
  return !!getRole();
}
