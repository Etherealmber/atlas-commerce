// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logout = vi.fn(async () => ({ status: 'ok', session: { state: 'anonymous' } }));

function installBridge(apiRequest?: ReturnType<typeof vi.fn>) {
  (window as any).atlasDesktop = {
    getCapabilities: vi.fn(async () => ({ status: 'ok', capabilities: { login: true, verify_otp: true, logout: true, session_status: true } })),
    login: vi.fn(async () => ({ status: 'error', error: 'otp_required' })),
    verifyOtp: vi.fn(async () => ({ status: 'ok', session: { state: 'authenticated', username: 'owner', role: 'owner' } })),
    getSessionStatus: vi.fn(async () => ({ status: 'ok', session: { state: 'anonymous' } })),
    logout,
    ...(apiRequest ? { apiRequest } : {}),
  };
}

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
  delete (window as any).atlasDesktop;
  delete (window as any).__atlasDesktopSession;
  logout.mockClear();
});

afterEach(() => {
  delete (window as any).atlasDesktop;
  delete (window as any).__atlasDesktopSession;
  vi.unstubAllGlobals();
});

describe('window.atlasDesktop adapter', () => {
  it('restores a tokenless desktop session from the host bootstrap', async () => {
    installBridge();
    localStorage.setItem('stock_auth_token', 'legacy-browser-token');
    (window as any).__atlasDesktopSession = {
      state: 'authenticated',
      username: 'Owner',
      role: 'owner',
      display_name: 'Owner',
    };
    const auth = await import('../auth');

    expect(auth.isLoggedIn()).toBe(true);
    expect(auth.getUsername()).toBe('owner');
    expect(auth.getRole()).toBe('owner');
    expect(auth.getToken()).not.toBe('legacy-browser-token');
    expect(localStorage.getItem('stock_auth_token')).toBeNull();

    auth.setToken('server-issued-raw-token', undefined, 'owner', 'admin');
    expect(localStorage.getItem('stock_auth_token')).toBeNull();
    expect(auth.getToken()).not.toBe('server-issued-raw-token');
  });

  it('awaits desktop logout and clears non-secret UI session state', async () => {
    installBridge();
    (window as any).__atlasDesktopSession = {
      state: 'authenticated',
      username: 'owner',
      role: 'owner',
    };
    const auth = await import('../auth');
    await auth.clearTokenAndLogout();

    expect(logout).toHaveBeenCalledTimes(1);
    expect(auth.getToken()).toBeNull();
    expect(auth.isLoggedIn()).toBe(false);
    expect(localStorage.getItem('stock_auth_user')).toBeNull();
    expect(localStorage.getItem('stock_role')).toBeNull();
    expect(localStorage.getItem('stock_auth_token')).toBeNull();
  });

  it('sends JSON API calls through window.atlasDesktop.apiRequest without fetch', async () => {
    const proxy = vi.fn(async (_request: { path: string; method: string; headers?: Record<string, string>; body?: string }) => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { success: true, data: { username: 'owner' } },
    }));
    installBridge(proxy);
    const directFetch = vi.fn(() => { throw new Error('direct fetch must not run'); });
    vi.stubGlobal('fetch', directFetch);
    const bridge = await import('../lib/desktopBridge');
    const response = await bridge.desktopFetch('/api/auth/me', {
      method: 'GET',
      headers: { Authorization: 'Bearer desktop-session-managed-by-rust' },
    });

    expect(proxy).toHaveBeenCalledTimes(1);
    expect(proxy.mock.calls[0][0]).toMatchObject({ path: '/api/auth/me', method: 'GET' });
    expect(directFetch).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { username: 'owner' } });
  });

  it('surfaces OTP challenge and resolves token-free authenticated session', async () => {
    installBridge();
    const bridge = await import('../lib/desktopBridge');
    await expect(bridge.desktopLogin('owner', 'runtime-password')).rejects.toMatchObject({ code: 'otp_required' });
    const session = await bridge.desktopVerifyOtp('runtime-otp');
    expect(session).toEqual({ state: 'authenticated', username: 'owner', role: 'owner' });
    expect(JSON.stringify(session)).not.toContain('token');
  });
});
