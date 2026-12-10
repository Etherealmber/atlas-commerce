import { getCachedFingerprint } from './fingerprint';
import { getApiBase } from './config';
import { invalidateGetCache } from './lib/perf';
import { clearDemoSession, isDemoToken } from './lib/demoSession';
import { clearDemoAgentCache } from './lib/demoAgentCache';

const TOKEN_KEY = 'stock_auth_token';
const SESSION_IP_KEY = 'stock_session_ip';
const ROLE_KEY = 'stock_role';
const USER_KEY = 'stock_auth_user';
const DISPLAY_NAME_KEY = 'stock_display_name';

// Avatar URL lives in memory only (never in DOM storage): it is refreshed
// from the API via setProfileCache(), so no DOM-storage text can ever flow
// into an <img> src (CodeQL js/dom-text-reinterpreted-as-html).
let memoryAvatarUrl = '';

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
  try {
    const raw = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((a) => a && typeof a.token === 'string' && !!a.token && typeof a.username === 'string' && !!a.username.trim()) : [];
  } catch { return []; }
}
function upsertSavedAccount(a: { username: string; role?: string; token: string }) {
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
  return localStorage.getItem(USER_KEY) || 'admin';
}

export function getDisplayName(): string {
  return localStorage.getItem(DISPLAY_NAME_KEY) || getUsername();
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
}

export function isLoggedIn(): boolean {
  return !!getToken();
}

type RoleRefreshResult = 'updated' | 'invalid' | 'unavailable' | 'switched';
const roleRefreshes = new Map<string, Promise<RoleRefreshResult>>();
const roleTransitions = new Map<string, string>();

export function getRefreshedTokenFor(token: string): string | null {
  const next = roleTransitions.get(token);
  return next && getToken() === next ? next : null;
}

/** Exchange a stale-role proof only after the server has rejected a request. */
export function refreshSessionRole(token: string, fingerprint: string): Promise<RoleRefreshResult> {
  if (getToken() !== token) return Promise.resolve(roleTransitions.get(token) === getToken() ? 'updated' : 'switched');
  const inFlight = roleRefreshes.get(token);
  if (inFlight) return inFlight;
  const base = getApiBase();
  const pending: Promise<RoleRefreshResult> = (async () => {
    try {
      const res = await fetch(`${base}/api/auth/role-refresh`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Device-Fingerprint': fingerprint || 'none' },
      });
      if (getToken() !== token || getApiBase() !== base) return 'switched';
      if (res.status === 401) return 'invalid';
      if (!res.ok) return 'unavailable';
      const body: any = await res.json();
      const data = body?.data;
      if (!body?.success || typeof data?.token !== 'string' || !data.token || data.username !== getUsername() || !['owner', 'admin', 'secretaire', 'stock', 'user'].includes(data.role)) return 'unavailable';
      if (getToken() !== token || getApiBase() !== base) return 'switched';
      roleTransitions.clear();
      roleTransitions.set(token, data.token);
      setToken(data.token, undefined, data.username, data.role);
      invalidateGetCache();
      setProfileCache({ username: data.username, role: data.role });
      return 'updated';
    } catch { return 'unavailable'; }
  })().finally(() => { roleRefreshes.delete(token); });
  roleRefreshes.set(token, pending);
  return pending;
}

export function startSessionGuard(): () => void {
  let stopped = false;

  const check = async () => {
    if (stopped) return;
    const token = getToken();
    if (!token) return;
    try {
      const fp = await Promise.race([
        getCachedFingerprint().catch(() => 'none'),
        new Promise<string>((r) => setTimeout(() => r('none'), 2500)),
      ]);
      let res = await fetch(`${getApiBase()}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}`, 'X-Device-Fingerprint': fp || 'none' },
      });
      let data: any = await res.json().catch(() => ({}));
      if (stopped || getToken() !== token) return;
      if (res.status === 409 && data.code === 'ROLE_CHANGED') {
        const refresh = await refreshSessionRole(token, fp);
        if (stopped || refresh === 'switched' || refresh === 'unavailable') return;
        if (refresh === 'invalid') {
          if (getToken() !== token) return;
          clearToken();
          if (!window.location.pathname.includes('/login')) window.location.href = '/login?reason=UNAUTHORIZED';
          return;
        }
        const current = getRefreshedTokenFor(token);
        if (!current) return;
        res = await fetch(`${getApiBase()}/api/auth/me`, { headers: { Authorization: `Bearer ${current}`, 'X-Device-Fingerprint': fp || 'none' } });
        data = await res.json().catch(() => ({}));
        if (stopped || getToken() !== current) return;
      }
      if (res.status === 401) {
        const code = isDemoToken(token) ? 'DEMO_EXPIRED' : (data.code || 'UNAUTHORIZED');
        clearToken();
        if (!window.location.pathname.includes('/login')) {
          window.location.href = '/login?reason=' + encodeURIComponent(code);
        }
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
      }
    } catch {
      /* ignore network */
    }
  };

  let lastCheckAt = 0;
  const checkIfDue = (force = false) => {
    const now = Date.now();
    if (!force && now - lastCheckAt < 15_000) return;
    lastCheckAt = now;
    void check();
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
    window.clearInterval(interval);
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

export function getRole(): string {
  return localStorage.getItem(ROLE_KEY) || 'user';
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

