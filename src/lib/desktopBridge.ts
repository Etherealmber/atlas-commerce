/**
 * Typed adapter for the desktop WebView bridge (`window.atlasDesktop`).
 *
 * IPC v2 contract (atlas-commerce-desktop):
 *   getCapabilities(), login(username, password), verifyOtp(code),
 *   getSessionStatus(), logout() → JSON envelope { version, id, status, session?, capabilities?, error? }.
 *
 * The current IPC v2 bridge exposes NO `apiRequest` proxy and never gives a
 * session token to JavaScript. Rust keeps the token in the OS vault and
 * exposes only a token-free SessionState. The optional `apiRequest` type and
 * `getDesktopApiProxy()` wiring stay ready for a future host addition; when
 * that method is absent, callers use the normal fetch path.
 *
 * On a normal web browser `window.atlasDesktop` is absent, so every helper is
 * a no-op / false.
 */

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
  /** Optional; NOT exposed by the current IPC v2 host. */
  apiRequest?: (request: DesktopApiRequest) => Promise<DesktopApiResponse>;
  /** Optional update bridge methods; absent methods are clean no-ops. */
  getUpdateStatus?: () => Promise<DesktopUpdateResponse>;
  checkUpdate?: (options?: { channel?: DesktopReleaseChannel; scope?: 'web-core' | 'full' }) => Promise<DesktopUpdateResponse>;
  applyUpdate?: (options?: { channel?: DesktopReleaseChannel; scope?: 'web-core' | 'full' }) => Promise<DesktopUpdateResponse>;
  setUpdateSettings?: (settings: DesktopUpdateSettings) => Promise<DesktopResponse>;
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

/** True only when a future host also exposes the optional authenticated API proxy. */
export function getDesktopApiProxy(): AtlasDesktopBridge['apiRequest'] | null {
  const bridge = getDesktopBridge();
  return bridge && typeof bridge.apiRequest === 'function' ? bridge.apiRequest.bind(bridge) : null;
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
