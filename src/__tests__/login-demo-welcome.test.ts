// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import Login from '../pages/Login';
import { setLang } from '../i18n/core';

vi.mock('motion/react', () => ({
  motion: new Proxy({}, { get: (_target, tag: string) => React.forwardRef(({ children, initial: _initial, animate: _animate, exit: _exit, transition: _transition, whileHover: _whileHover, whileTap: _whileTap, ...props }: any, ref: any) => React.createElement(tag, { ...props, ref }, children)) }),
  AnimatePresence: ({ children }: any) => children,
}));
vi.mock('../fingerprint', () => ({
  getCachedFingerprint: vi.fn().mockResolvedValue('demo-device'),
  isBiometricAvailable: vi.fn().mockResolvedValue(false),
  isWebAuthnAvailable: vi.fn().mockReturnValue(false),
  registerWebAuthn: vi.fn(), authenticateWebAuthn: vi.fn(),
  setStoredBiometricCredentialId: vi.fn(), getStoredBiometricCredentialId: vi.fn(),
  getDeviceLabel: vi.fn().mockReturnValue('test'), getDeviceMeta: vi.fn().mockReturnValue({}),
}));
vi.mock('../auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../auth')>()),
  isLoggedIn: () => false,
}));

function response(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe('demo mode welcome screen', () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;
  let loginResponses: Array<() => Promise<any> | any>;
  let renderOptions: any;

  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    sessionStorage.clear();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
        ...(query.includes('prefers-reduced-motion') ? { matches: true } : {}),
      }),
    });
    renderOptions = undefined;
    (window as any).turnstile = {
      render: vi.fn((_el: HTMLElement, options: any) => { renderOptions = options; return 'widget-id'; }),
      remove: vi.fn(),
      reset: vi.fn(),
    };
    loginResponses = [async () => new Promise(() => {})];
    fetchMock = vi.fn(async (url: string) => {
      const value = String(url);
      if (value.includes('/api/auth/turnstile-config')) return response({ data: { enabled: true, site_key: 'site-key' } });
      if (value.includes('/api/auth/device-status')) return response({ trusted: false, password_configured: true });
      if (value.includes('/api/demo/config')) return response({ success: true, data: { enabled: true } });
      if (value.includes('/api/auth/me')) return response({ success: true, data: { username: 'test', role: 'owner' } });
      if (value.includes('/api/auth/login')) {
        const next = loginResponses.length > 1 ? loginResponses.shift()! : loginResponses[0];
        return await next();
      }
      return response({});
    });
    vi.stubGlobal('fetch', fetchMock);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    setLang('fr');
    delete (window as any).turnstile;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function mountAndSubmit() {
    await act(async () => {
      root.render(React.createElement(
        MemoryRouter, { initialEntries: ['/login'] },
        React.createElement(Routes, null,
          React.createElement(Route, { path: '/login', element: React.createElement(Login) }),
          React.createElement(Route, { path: '/dashboard', element: React.createElement('div', null, 'APP_READY') }),
        ),
      ));
    });
    await act(async () => { await Promise.resolve(); });
    if (renderOptions) await act(async () => { renderOptions.callback('turnstile-token'); });
    for (const [selector, value] of [['#username', 'test'], ['#password', 'test']] as const) {
      const input = container.querySelector<HTMLInputElement>(selector)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }

  it('immediately leaves the login form for the full-screen welcome while the actor wakes', async () => {
    await mountAndSubmit();
    expect(container.querySelector('.atlas-demo-welcome')).not.toBeNull();
    expect(container.querySelector('.atlas-demo-welcome__spinner')).toBeNull();
    expect(container.textContent).toContain('Chargement du mode démo…');
    expect(container.querySelector('#username')).toBeNull();
    expect(container.querySelector('.atlas-login-card')).toBeNull();
    expect(container.querySelector('.atlas-login-alert')).toBeNull();
    expect(container.textContent).not.toContain('Le mode démo se prépare');
  });

  it('resolves background retries into the app while reusing the retry token', async () => {
    loginResponses = [
      async () => response({ success: false, code: 'DEMO_UNAVAILABLE', retryable: true, retry_token: 'proof-1', error: 'warming' }, 503),
      async () => response({
        success: true,
        token: 'atlasdemo.fp.1.9999999999999.sig~inner',
        username: 'test',
        role: 'owner',
        demo: { active: true, state: 'new', minutes: 15, started_at: Date.now(), expires_at: Date.now() + 900_000 },
      }),
    ];
    await mountAndSubmit();
    expect(container.textContent).toContain('Chargement du mode démo…');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
    await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain('APP_READY');
    const loginCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/auth/login'));
    expect(loginCalls).toHaveLength(2);
    const firstBody = JSON.parse(String(loginCalls[0][1]?.body));
    const secondBody = JSON.parse(String(loginCalls[1][1]?.body));
    expect(firstBody.turnstile_token).toBe('turnstile-token');
    expect(secondBody.demo_retry_token).toBe('proof-1');
  });

  it('shows a clean retry state on the welcome screen after all retries are exhausted', async () => {
    vi.useFakeTimers();
    loginResponses = [async () => response({ success: false, code: 'DEMO_UNAVAILABLE', retryable: true, retry_token: 'proof-1', error: 'Le mode démo se prépare. Nouvelle tentative en cours…' }, 503)];
    await mountAndSubmit();
    expect(container.querySelector('.atlas-demo-welcome')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(container.querySelector('.atlas-demo-welcome')).not.toBeNull();
    expect(container.textContent).toContain('Le mode démo est momentanément indisponible');
    expect(container.textContent).not.toContain('Le mode démo se prépare');
    expect(container.querySelector('.atlas-login-card')).toBeNull();
    expect(container.querySelector('.atlas-login-alert')).toBeNull();
    const retry = container.querySelector<HTMLButtonElement>('.atlas-demo-welcome__retry');
    expect(retry).not.toBeNull();
    expect(retry!.textContent).toContain('Réessayer');
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/auth/login'))).toHaveLength(6);
  });
});
