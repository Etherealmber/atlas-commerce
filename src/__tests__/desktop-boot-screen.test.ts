// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  BOOT_SCREEN_ID,
  BOOT_SCREEN_TEXT,
  dismissBootScreen,
  installBootScreen,
} from '../lib/desktopBootScreen';

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="root"></div>';
  dismissBootScreen();
});

afterEach(() => {
  dismissBootScreen();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

it('owns the boot screen in TypeScript with the real brand assets and exact text', () => {
  installBootScreen({ maxDurationMs: 5000 });
  const screen = document.getElementById(BOOT_SCREEN_ID)!;
  expect(screen).not.toBeNull();
  expect(screen.textContent).toBe(BOOT_SCREEN_TEXT);
  expect(BOOT_SCREEN_TEXT).toBe('Atlas Commerce');
  expect(screen.querySelector<HTMLImageElement>('.atlas-boot-screen__logo--light')?.getAttribute('src')).toBe('/atlas-icon-light.png');
  expect(screen.querySelector<HTMLImageElement>('.atlas-boot-screen__logo--dark')?.getAttribute('src')).toBe('/atlas-icon-dark.png');
  expect(screen.getAttribute('role')).toBe('status');
  expect(document.getElementById('atlas-boot-screen-style')?.textContent).toContain('will-change: transform');
  expect(document.getElementById('atlas-boot-screen-style')?.textContent).toContain('transform: rotate(360deg)');
  expect(document.getElementById('atlas-boot-screen-style')?.textContent).toContain('prefers-reduced-motion: reduce');
});

it('dismisses once the app root renders and has a bounded timeout', async () => {
  installBootScreen({ maxDurationMs: 5000 });
  const root = document.getElementById('root')!;
  root.appendChild(document.createElement('main'));
  await Promise.resolve();
  await Promise.resolve();
  expect(document.getElementById(BOOT_SCREEN_ID)?.classList.contains('is-hiding')).toBe(true);
  vi.advanceTimersByTime(200);
  expect(document.getElementById(BOOT_SCREEN_ID)).toBeNull();

  root.replaceChildren();
  installBootScreen({ maxDurationMs: 500 });
  expect(document.getElementById(BOOT_SCREEN_ID)).not.toBeNull();
  vi.advanceTimersByTime(500);
  expect(document.getElementById(BOOT_SCREEN_ID)?.classList.contains('is-hiding')).toBe(true);
  vi.advanceTimersByTime(200);
  expect(document.getElementById(BOOT_SCREEN_ID)).toBeNull();
});

it('removes the old inline splash lockup from index.html', () => {
  const html = readFileSync('index.html', 'utf8');
  expect(html).not.toContain('id="splash"');
  expect(html).not.toContain('sp-word');
  expect(html).not.toContain('sp-lockup');
  expect(html).toContain('/src/main.tsx');
});

it('keeps the first-run setup out of the login page', () => {
  const login = readFileSync('src/pages/Login.tsx', 'utf8');
  const app = readFileSync('src/App.tsx', 'utf8');
  expect(login).not.toContain('DesktopFirstRunSetup');
  expect(app.indexOf('<DesktopFirstRunSetup')).toBeGreaterThan(app.indexOf('function DesktopShell'));
});
