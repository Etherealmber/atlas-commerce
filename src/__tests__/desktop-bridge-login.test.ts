// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import Login from '../pages/Login';
import { setLang } from '../i18n/core';
import * as auth from '../auth';
import { api } from '../api';
import { invalidateGetCache } from '../lib/perf';

vi.mock('motion/react', () => ({
  motion: new Proxy({}, {
    get: (_target, tag: string) => React.forwardRef(({ children, initial: _initial, animate: _animate, exit: _exit, transition: _transition, whileHover: _whileHover, whileTap: _whileTap, ...props }: any, ref: any) =>
      React.createElement(tag, { ...props, ref }, children)),
  }),
  AnimatePresence: ({ children }: any) => children,
}));
vi.mock('../fingerprint', () => ({
  getCachedFingerprint: vi.fn().mockResolvedValue('desktop-test-device'),
  isBiometricAvailable: vi.fn().mockResolvedValue(false),
  isWebAuthnAvailable: vi.fn().mockReturnValue(false),
  registerWebAuthn: vi.fn(),
  authenticateWebAuthn: vi.fn(),
  setStoredBiometricCredentialId: vi.fn(),
  getStoredBiometricCredentialId: vi.fn(),
  getDeviceLabel: vi.fn().mockReturnValue('Desktop'),
  getDeviceMeta: vi.fn().mockReturnValue({}),
}));
vi.mock('../auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth')>();
  return { ...actual, setToken: vi.fn(actual.setToken) };
});

function response(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers({ 'Content-Type': 'application/json' }) };
}

function authenticatedSession(username = 'owner', role = 'owner', display_name = 'Owner') {
  return { state: 'authenticated' as const, username, role, display_name, server_url: 'https://stock.afmarbre.com' };
}

function coreDesktopBridge(overrides: Record<string, unknown> = {}) {
  return {
    getCapabilities: vi.fn(async () => ({ status: 'ok', capabilities: { login: true, verify_otp: true, logout: true, session_status: true } })),
    getSessionStatus: vi.fn(async () => ({ status: 'ok', session: { state: 'anonymous' } })),
    login: vi.fn(async () => ({ status: 'error', error: 'otp_required' })),
    verifyOtp: vi.fn(async () => ({ status: 'ok', session: authenticatedSession() })),
    logout: vi.fn(async () => ({ status: 'ok', session: { state: 'anonymous' } })),
    ...overrides,
  };
}

describe('desktop IPC adapter', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    sessionStorage.clear();
    auth.applyDesktopSession(null);
    invalidateGetCache();
    vi.mocked(auth.setToken).mockClear();
    delete (window as any).atlasDesktop;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
        ...(query.includes('prefers-reduced-motion') ? { matches: true } : {}),
      }),
    });
    fetchMock = vi.fn(async (url: string) => {
      const value = String(url);
      if (value.includes('/api/auth/turnstile-config')) return response({ data: { enabled: false, site_key: null } });
      if (value.includes('/api/auth/device-status')) return response({ trusted: false, password_configured: true });
      if (value.includes('/api/demo/config')) return response({ success: true, data: { enabled: true } });
      if (value.includes('/api/auth/me')) return response({ success: true, data: { username: 'alice', role: 'owner', display_name: 'Alice' } });
      return response({});
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    container?.remove();
    container = null;
    auth.applyDesktopSession(null);
    delete (window as any).atlasDesktop;
    localStorage.clear();
    sessionStorage.clear();
    setLang('fr');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function mountLogin() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    return act(async () => {
      root!.render(React.createElement(
        MemoryRouter, { initialEntries: ['/login'] },
        React.createElement(Routes, null,
          React.createElement(Route, { path: '/login', element: React.createElement(Login) }),
          React.createElement(Route, {
            path: '/dashboard',
            element: React.createElement(() => React.createElement('div', null,
              `SESSION:${auth.getDisplayName()}:${auth.getRole()}:${String(auth.isLoggedIn())}`,
            )),
          }),
        ),
      ));
    });
  }

  async function typeInto(selector: string, value: string) {
    const input = container!.querySelector<HTMLInputElement>(selector)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  async function submitForm() {
    await act(async () => {
      container!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => { await Promise.resolve(); });
  }

  it('keeps web login and OTP unchanged when window.atlasDesktop is absent', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const value = String(url);
      if (value.includes('/api/auth/turnstile-config')) return response({ data: { enabled: false, site_key: null } });
      if (value.includes('/api/auth/device-status')) return response({ trusted: false, password_configured: true });
      if (value.includes('/api/demo/config')) return response({ success: true, data: { enabled: true } });
      if (value.includes('/api/auth/login')) {
        expect(JSON.parse(String(init?.body)).username).toBe('alice');
        return response({ needs_otp: true, message: 'Code envoyé.' });
      }
      if (value.includes('/api/auth/verify-otp')) {
        expect(JSON.parse(String(init?.body)).otp).toBe('123456');
        return response({ token: 'web-token', username: 'alice', role: 'owner' });
      }
      if (value.includes('/api/auth/me')) return response({ success: true, data: { username: 'alice', role: 'owner', display_name: 'Alice' } });
      return response({});
    });

    await mountLogin();
    await typeInto('#username', 'alice');
    await typeInto('#password', 'secret');
    await submitForm();
    expect(container!.querySelector('#otp')).not.toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/auth/login'))).toBe(true);

    await typeInto('#otp', '123456');
    await submitForm();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1200)); });

    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/auth/verify-otp'))).toBe(true);
    expect(localStorage.getItem('stock_auth_token')).toBe('web-token');
    expect(vi.mocked(auth.setToken)).toHaveBeenCalled();
    expect(container!.textContent).toContain('SESSION:Alice:owner:true');
  });

  it('routes desktop login and OTP through window.atlasDesktop without storing a token', async () => {
    const desktop = coreDesktopBridge();
    (window as any).atlasDesktop = desktop;

    await mountLogin();
    await typeInto('#username', 'owner');
    await typeInto('#password', 'secret');
    await submitForm();

    expect(desktop.login).toHaveBeenCalledWith('owner', 'secret');
    expect(container!.querySelector('#otp')).not.toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/auth/login'))).toBe(false);
    // Desktop real login goes through the native bridge, not the web login endpoint.
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/auth/login'))).toBe(false);
    expect(localStorage.getItem('stock_auth_token')).toBeNull();

    await typeInto('#otp', '654321');
    await submitForm();

    expect(desktop.verifyOtp).toHaveBeenCalledWith('654321');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1200)); });

    // Token-free SessionState rendered from Rust; afterToken/setToken never used.
    expect(container!.textContent).toContain('SESSION:Owner:owner:true');
    expect(vi.mocked(auth.setToken)).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/auth/verify-otp'))).toBe(false);
    expect(localStorage.getItem('stock_auth_token')).toBeNull();
    expect(localStorage.getItem('stock_auth_user')).toBeNull();
    expect(localStorage.getItem('stock_role')).toBeNull();
    expect(JSON.stringify({ ...localStorage })).not.toContain('654321');
    const sessionDump = Array.from({ length: sessionStorage.length }, (_, i) => `${sessionStorage.key(i)}=${sessionStorage.getItem(sessionStorage.key(i)!)}`).join('|');
    expect(sessionDump).not.toContain('654321');
    expect(sessionDump).not.toContain('secret');
    expect(document.cookie).not.toContain('secret');
  });

  it('restores an authenticated desktop vault session on the login page', async () => {
    const desktop = coreDesktopBridge({
      getSessionStatus: vi.fn(async () => ({ status: 'ok', session: authenticatedSession('owner', 'owner', 'Owner') })),
    });
    (window as any).atlasDesktop = desktop;

    await mountLogin();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(desktop.getSessionStatus).toHaveBeenCalledTimes(1);
    expect(auth.isLoggedIn()).toBe(true);
    expect(container!.textContent).toContain('SESSION:Owner:owner:true');
  });

  it('calls window.atlasDesktop.logout and clears desktop UI state', async () => {
    const desktop = coreDesktopBridge();
    (window as any).atlasDesktop = desktop;
    auth.applyDesktopSession(authenticatedSession('owner', 'owner', 'Owner'));
    expect(auth.isLoggedIn()).toBe(true);
    expect(auth.getUsername()).toBe('owner');

    await auth.logoutSession();

    expect(desktop.logout).toHaveBeenCalledTimes(1);
    expect(auth.isLoggedIn()).toBe(false);
    expect(auth.getUsername()).toBe('admin');
    expect(localStorage.getItem('stock_auth_token')).toBeNull();
  });

  it('bounds desktop logout when the host logout call never answers', async () => {
    vi.useFakeTimers();
    const desktop = coreDesktopBridge({ logout: vi.fn(() => new Promise(() => {})) });
    (window as any).atlasDesktop = desktop;
    auth.applyDesktopSession(authenticatedSession());

    const pending = auth.logoutSession();
    await vi.advanceTimersByTimeAsync(3000);
    await expect(pending).resolves.toBeUndefined();

    expect(desktop.logout).toHaveBeenCalledTimes(1);
    expect(auth.isLoggedIn()).toBe(false);
  });

  it('uses normal fetch without a bearer when IPC v2 exposes no apiRequest proxy', async () => {
    const desktop = coreDesktopBridge();
    expect('apiRequest' in desktop).toBe(false);
    (window as any).atlasDesktop = desktop;
    auth.applyDesktopSession(authenticatedSession());
    invalidateGetCache();
    fetchMock.mockClear();

    const result = await api.getMe();

    expect(result.data.username).toBe('alice');
    const call = fetchMock.mock.calls.find(([url]) => String(url).includes('/api/auth/me'));
    expect(call).toBeTruthy();
    const headers = (call![1] as RequestInit).headers as Record<string, string>;
    expect(Object.keys(headers).some((key) => key.toLowerCase() === 'authorization')).toBe(false);
  });

  it('routes authenticated API requests through the desktop proxy when exposed', async () => {
    const apiRequest = vi.fn(async (_request: { path: string; method: string; headers: Record<string, string> }) => ({
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      body: { success: true, data: { username: 'owner', role: 'owner', display_name: 'Owner' } },
    }));
    (window as any).atlasDesktop = coreDesktopBridge({ apiRequest });
    auth.applyDesktopSession(authenticatedSession());
    invalidateGetCache();
    fetchMock.mockClear();

    const result = await api.getMe();

    expect(apiRequest).toHaveBeenCalledTimes(1);
    const request = apiRequest.mock.calls[0][0];
    expect(request.path).toBe('/api/auth/me');
    expect(request.method).toBe('GET');
    expect(Object.keys(request.headers).some((key) => key.toLowerCase() === 'authorization')).toBe(false);
    expect(result.data.username).toBe('owner');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
