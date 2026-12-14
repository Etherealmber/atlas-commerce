// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import Settings from '../pages/Settings';

vi.mock('motion/react', async () => {
  const React = await import('react');
  const motion = new Proxy({}, { get: (_target, tag: string) => React.forwardRef(({ children, initial: _initial, animate: _animate, exit: _exit, transition: _transition, whileHover: _whileHover, whileTap: _whileTap, layout: _layout, layoutId: _layoutId, variants: _variants, ...props }: any, ref: any) => React.createElement(tag, { ...props, ref }, children)) });
  return { motion, AnimatePresence: ({ children }: any) => children, MotionConfig: ({ children }: any) => children, useReducedMotion: () => true };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('loads a fresh configured company name and mirrors edits into the summary immediately', async () => {
  localStorage.setItem('stock_auth_token', 'test-owner-token');
  localStorage.setItem('stock_role', 'owner');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, data: {} })));
  const getSettings = vi.spyOn(api, 'getSettings').mockResolvedValue({ data: {
    company_name: 'Configured Marble Co.', currency: 'MAD', tax_rate: 20,
  } } as any);
  vi.spyOn(api, 'getMe').mockResolvedValue({ data: { is_owner: true, role: 'owner', username: 'owner' } } as any);

  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(
    MemoryRouter,
    { initialEntries: ['/settings?tab=company'] },
    createElement(Settings),
  )));
  await vi.waitFor(() => expect(host?.querySelector('[data-company-name]')?.textContent).toBe('Configured Marble Co.'));

  expect(getSettings).toHaveBeenCalledWith(true);
  const companyInput = host.querySelector('[data-settings-anchor="company_name"] input') as HTMLInputElement;
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setValue.call(companyInput, 'Updated Marble Co.');
    companyInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.querySelector('[data-company-name]')?.textContent).toBe('Updated Marble Co.');
});

it('refreshes a cached Settings snapshot on mount rather than trusting it for the company card', async () => {
  localStorage.setItem('stock_auth_token', 'test-owner-token');
  localStorage.setItem('stock_role', 'owner');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, data: {
    company_name: 'Atlas Commerce', currency: 'USD', tax_rate: 5,
  } })));
  await api.getSettings();

  let resolveFresh!: (result: any) => void;
  const getSettings = vi.spyOn(api, 'getSettings').mockImplementation(() => new Promise(resolve => { resolveFresh = resolve; }));
  vi.spyOn(api, 'getMe').mockResolvedValue({ data: { is_owner: true, role: 'owner', username: 'owner' } } as any);

  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(
    MemoryRouter,
    { initialEntries: ['/settings?tab=profile'] },
    createElement(Settings),
  )));
  expect(host.querySelector('[data-company-name]')?.textContent).toBe('Atlas Commerce');
  expect(getSettings).toHaveBeenCalledWith(true);

  await act(async () => resolveFresh({ data: {
    company_name: 'Current configured name', currency: 'MAD', tax_rate: 20,
  } }));
  expect(host.querySelector('[data-company-name]')?.textContent).toBe('Current configured name');
});
