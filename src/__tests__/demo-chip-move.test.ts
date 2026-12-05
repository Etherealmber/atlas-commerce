// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { DemoProvider } from '../context/DemoContext';

vi.mock('../auth', () => ({ getToken: () => 'atlasdemo.test', clearToken: vi.fn() }));
vi.mock('../lib/demoSession', () => ({
  DEMO_EVENT: 'atlas-demo-session', DEMO_STORAGE_KEY: 'atlas_demo_session',
  durationLabel: () => '1 heure', formatCountdown: () => '59:00', isDemoToken: () => true,
  getDemoSession: () => ({ minutes: 60, window_hours: 24, intro_seen: true, expires_at: Date.now() + 3_600_000 }),
  setDemoSession: vi.fn(), markDemoIntroSeen: vi.fn(),
}));

it('moves the demo badge with the keyboard and keeps it within the viewport', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/products'] }, createElement(DemoProvider, null, 'Page'))));
    const chip = host.querySelector<HTMLElement>('.demo-chip')!;
    vi.spyOn(chip, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 20, width: 200, height: 36, right: 210, bottom: 56, x: 10, y: 20, toJSON: () => ({}) });
    const handle = chip.querySelector<HTMLButtonElement>('.demo-chip-drag')!;
    await act(async () => handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(chip.style.left).toBe('20px'); expect(chip.style.top).toBe('20px');
    await act(async () => handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })));
    expect(chip.style.top).toBe('10px');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});
