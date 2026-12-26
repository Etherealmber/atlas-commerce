/**
 * Typed adapter for the desktop WebView bridge (`window.atlasDesktop`).
 *
 * IPC v2 contract (atlas-commerce-desktop):
 *   getCapabilities(), login(username, password), verifyOtp(code),
 *   getSessionStatus(), logout() → JSON envelope { version, id, status, session?, capabilities?, error? }.
 *
 * The IPC v2 auth bridge never gives a session token to JavaScript. Rust keeps
 * the token in the OS vault and exposes only a token-free SessionState. The
 * desktop host also provides `apiRequest`: JSON API calls are forwarded by the
 * host, which injects the vault-held token only inside Rust. When that optional
 * method is absent (older host), callers use the normal fetch path.
 *
 * On a normal web browser `window.atlasDesktop` is absent, so every helper is
 * a no-op / false.
 */

import type { DesktopSettingsBridge } from './desktopHost';

export type {
  DesktopHostMarker,
  DesktopSettingsBridge,
  DesktopSettingsView,
  DesktopOfflineSettings,
} from './desktopHost';
export {
  applyDesktopHostMarkers,
  getDesktopHostMarker,
  getDesktopSettingsBridge,
  hasDesktopHostBridge,
  isDesktopHostAvailable,
  isNativeShellMode,
  clampOfflineSettings,
  DEFAULT_OFFLINE_SETTINGS,
  MAX_OFFLINE_LIMIT_MB,
} from './desktopHost';

export type DesktopErrorCode =
  | 'invalid_credentials'
  | 'otp_required'
  | 'invalid_otp'
  | 'rate_limited'
  | 'vault_unavailable'
  | 'transport'
  | 'timeout'
  | 'cancelled'
  | 'internal';

export type DesktopSessionState =
  | { state: 'anonymous' }
  | {
      state: 'authenticated';
      username: string;
      role: string;
      display_name?: string;
      server_url?: string;
    };

export type DesktopCapabilities = {
  login: boolean;
  verify_otp: boolean;
  logout: boolean;
  session_status: boolean;
};

export type DesktopResponse = {
  version?: number;
  id?: number;
  status?: 'ok' | 'error';
  session?: DesktopSessionState;
  capabilities?: DesktopCapabilities;
  error?: DesktopErrorCode;
};

export type DesktopApiRequest = {
  path: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
};

export type DesktopApiResponse = {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
};

export type DesktopReleaseChannel = 'release' | 'prerelease';

export type DesktopUpdateState = {
  web_version?: string;
  webVersion?: string;
  web_commit?: string;
  web_commit_sha?: string;
  webCommit?: string;
  rust_version?: string;
  rustVersion?: string;
  channel?: DesktopReleaseChannel | 'stable';
  active_mirror?: string;
  activeMirror?: string;
  mirror_source?: string;
  update_auto_silent?: boolean;
  update_auto_download?: boolean;
  autostart?: boolean;
  web_core_update_available?: boolean;
  full_update_available?: boolean;
  available_version?: string | null;
  availableVersion?: string | null;
};

export type DesktopUpdateSettings = {
  update_auto_silent?: boolean;
  update_auto_download?: boolean;
  autostart?: boolean;
};

export type DesktopUpdateResponse = DesktopResponse & { update?: DesktopUpdateState };

export type AtlasDesktopBridge = {
  getCapabilities?: () => Promise<DesktopResponse>;
  login?: (username: string, password: string) => Promise<DesktopResponse>;
  verifyOtp?: (code: string) => Promise<DesktopResponse>;
  getSessionStatus?: () => Promise<DesktopResponse>;
  logout?: () => Promise<DesktopResponse>;
  /** Optional authenticated API proxy; exposed by the Wry host. */
  apiRequest?: (request: DesktopApiRequest) => Promise<DesktopApiResponse>;
  /** Optional update bridge methods; absent methods are clean no-ops. */
  getUpdateStatus?: () => Promise<DesktopUpdateResponse>;
  checkUpdate?: (options?: { channel?: DesktopReleaseChannel; scope?: 'web-core' | 'full' }) => Promise<DesktopUpdateResponse>;
  applyUpdate?: (options?: { channel?: DesktopReleaseChannel; scope?: 'web-core' | 'full' }) => Promise<DesktopUpdateResponse>;
  setUpdateSettings?: (settings: DesktopUpdateSettings) => Promise<DesktopResponse>;
  /** Optional host-side desktop update/autostart settings. */
  getDesktopSettings?: DesktopSettingsBridge['getDesktopSettings'];
  checkForUpdate?: DesktopSettingsBridge['checkForUpdate'];
  installUpdate?: DesktopSettingsBridge['installUpdate'];
  setAutoDownload?: DesktopSettingsBridge['setAutoDownload'];
  setAutoSilent?: DesktopSettingsBridge['setAutoSilent'];
  setAutostart?: DesktopSettingsBridge['setAutostart'];
  setCloseToTray?: DesktopSettingsBridge['setCloseToTray'];
};

export class DesktopBridgeError extends Error {
  constructor(public code: DesktopErrorCode | 'unavailable') {
    super(code === 'otp_required' ? 'OTP required' : 'Desktop authentication unavailable');
    this.name = 'DesktopBridgeError';
  }
}

/** Return the injected bridge only when all core IPC v2 operations exist. */
export function getDesktopBridge(): AtlasDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { atlasDesktop?: AtlasDesktopBridge }).atlasDesktop;
  if (!bridge || typeof bridge !== 'object') return null;
  if (
    typeof bridge.getCapabilities !== 'function' ||
    typeof bridge.login !== 'function' ||
    typeof bridge.verifyOtp !== 'function' ||
    typeof bridge.getSessionStatus !== 'function' ||
    typeof bridge.logout !== 'function'
  ) {
    return null;
  }
  return bridge;
}

export function isDesktopBridgeAvailable(): boolean {
  return getDesktopBridge() !== null;
}

/** Bound proxy accessor when the host exposes `window.atlasDesktop.apiRequest`. */
export function getDesktopApiProxy(): AtlasDesktopBridge['apiRequest'] | null {
  const bridge = getDesktopBridge();
  return bridge && typeof bridge.apiRequest === 'function' ? bridge.apiRequest.bind(bridge) : null;
}

/** Session projection injected synchronously by the Wry host before any module runs. */
export function getDesktopBootstrapSession(): DesktopSessionState | null {
  if (typeof window === 'undefined') return null;
  const raw = (window as unknown as { __atlasDesktopSession?: unknown }).__atlasDesktopSession;
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (
    value.state !== 'authenticated' ||
    typeof value.username !== 'string' ||
    !value.username.trim() ||
    typeof value.role !== 'string' ||
    !value.role.trim()
  ) {
    return null;
  }
  return {
    state: 'authenticated',
    username: value.username.trim().toLowerCase(),
    role: value.role,
    ...(typeof value.display_name === 'string' ? { display_name: value.display_name } : {}),
    ...(typeof value.server_url === 'string' ? { server_url: value.server_url } : {}),
  };
}

function desktopResponseHeaders(headers?: Record<string, string>): Headers {
  return new Headers(headers || {});
}

/**
 * Route a JSON API fetch through the host's token-managed proxy when available.
 * The non-secret session marker in the Authorization header is ignored by Rust.
 * Non-string bodies and streaming callers fall back to normal fetch (which the
 * Wry host proxies at the custom-scheme layer as well).
 */
export async function desktopFetch(path: string, init?: RequestInit): Promise<Response> {
  const proxy = getDesktopApiProxy();
  const method = String(init?.method || 'GET').toUpperCase();
  if (!proxy || init?.body != null && typeof init.body !== 'string') return fetch(path, init);
  const headerObject: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, key) => {
    headerObject[key] = value;
  });
  const result = await proxy({
    path,
    method,
    headers: headerObject,
    body: typeof init?.body === 'string' ? init.body : undefined,
    signal: init?.signal ?? undefined,
  });
  const headers = desktopResponseHeaders(result.headers);
  const noBody = result.status === 204 || result.status === 205 || result.status === 304;
  let body: BodyInit | null = null;
  if (!noBody) {
    body = typeof result.body === 'string' ? result.body : JSON.stringify(result.body ?? null);
  }
  return new Response(body, { status: result.status, headers });
}

function normalizeEnvelope(value: unknown): DesktopResponse {
  if (!value || typeof value !== 'object') throw new DesktopBridgeError('unavailable');
  return value as DesktopResponse;
}

async function call(operation: (bridge: AtlasDesktopBridge) => Promise<DesktopResponse> | undefined): Promise<DesktopResponse> {
  const bridge = getDesktopBridge();
  if (!bridge) throw new DesktopBridgeError('unavailable');
  let envelope: DesktopResponse;
  try {
    envelope = normalizeEnvelope(await operation(bridge));
  } catch (error) {
    if (error instanceof DesktopBridgeError) throw error;
    throw new DesktopBridgeError('transport');
  }
  if (envelope.status === 'error') throw new DesktopBridgeError(envelope.error || 'internal');
  if (envelope.status !== 'ok') throw new DesktopBridgeError('unavailable');
  return envelope;
}

export async function desktopLogin(username: string, password: string): Promise<DesktopSessionState> {
  const envelope = await call((bridge) => bridge.login?.(username, password));
  if (!envelope.session) throw new DesktopBridgeError('unavailable');
  return envelope.session;
}

export async function desktopVerifyOtp(code: string): Promise<DesktopSessionState> {
  const envelope = await call((bridge) => bridge.verifyOtp?.(code));
  if (!envelope.session) throw new DesktopBridgeError('unavailable');
  return envelope.session;
}

/** Returns the authenticated projection, or null for an anonymous session. */
export async function desktopGetSessionStatus(): Promise<DesktopSessionState | null> {
  const envelope = await call((bridge) => bridge.getSessionStatus?.());
  if (!envelope.session || envelope.session.state !== 'authenticated') return null;
  return envelope.session;
}

export async function desktopLogout(): Promise<void> {
  await call((bridge) => bridge.logout?.());
}

// Re-export native shell-state helpers for consumers that look them up here.
export * from './nativeShellState';
