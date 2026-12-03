// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { WelcomePreview } from '../components/WelcomePreview';
import { WelcomeThemePreview } from '../components/WelcomeThemePreview';
import { readFileSync } from 'node:fs';
import {
  WELCOME_PREVIEWS, WELCOME_PREVIEW_START, WELCOME_FEATURES_STEP,
  WELCOME_COMPARE_STEP, WELCOME_FINAL_STEP, WELCOME_STEP_COUNT,
  WELCOME_STEP_KEY, getWelcomeStep, setWelcomeStep, resetWelcome,
  markWelcomeCompleted, isWelcomeCompleted,
} from '../lib/welcome';

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('welcome theme previews', () => {
  it('renders fictional light, dark and split system interfaces without images', () => {
    for (const mode of ['light', 'dark', 'system'] as const) {
      const html = renderToStaticMarkup(createElement(WelcomeThemePreview, { mode }));
      expect(html).toContain(`data-theme-preview="${mode}"`);
      expect(html).toContain('Tableau de bord');
      expect(html).not.toContain('<img');
      expect(html).toContain(mode === 'dark' ? 'welcome-theme-mock--dark' : 'welcome-theme-mock--light');
      if (mode === 'system') expect(html).toContain('welcome-theme-mock--dark');
    }
  });
  it('does not use screenshot paths in desktop or phone welcome UI', () => {
    for (const file of ['src/pages/Welcome.tsx', 'src/components/WelcomePreview.tsx', 'src/components/WelcomeThemePreview.tsx', 'src/mobile/PhoneWelcome.tsx']) {
      expect(readFileSync(file, 'utf8')).not.toContain('/shots/');
    }
    // The profile avatar remains intentional user content, not an app screenshot.
    expect(readFileSync('src/pages/Welcome.tsx', 'utf8')).toContain('onClick={() => pickTheme(opt.id)}');
  });
});

describe('welcome capture steps', () => {
  it('gives each of the seven captures its own screen before overview and comparison', () => {
    expect(WELCOME_PREVIEWS).toHaveLength(7);
    expect(new Set(WELCOME_PREVIEWS.map((p) => p.src)).size).toBe(7);
    expect(WELCOME_FEATURES_STEP).toBe(WELCOME_PREVIEW_START + WELCOME_PREVIEWS.length);
    expect(WELCOME_COMPARE_STEP).toBe(WELCOME_FEATURES_STEP + 1);
    expect(WELCOME_FINAL_STEP).toBe(WELCOME_COMPARE_STEP + 1);
    expect(WELCOME_STEP_COUNT).toBe(WELCOME_FINAL_STEP + 1);
  });

  it('renders an interactive fictional preview with navigation for every step', () => {
    for (let index = 0; index < WELCOME_PREVIEWS.length; index++) {
      const html = renderToStaticMarkup(createElement(WelcomePreview, { index, onPrevious() {}, onNext() {} }));
      expect(html).toContain(`Aperçu ${index + 1} sur 7`);
      expect(html).toContain('APERÇU FICTIF');
      expect(html).toContain('aria-pressed="true"');
      expect(html).toContain('Aucune donnée réelle');
      expect(html).toContain('Précédent'); expect(html).toContain('Suivant');
    }
  });

  it('updates the preview when another function is tapped', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const node = document.createElement('div'); document.body.appendChild(node);
    const root = createRoot(node);
    await act(async () => root.render(createElement(WelcomePreview, { index: 0, onPrevious() {}, onNext() {} })));
    const button = [...node.querySelectorAll<HTMLButtonElement>('.welcome-interactive__options button')][1];
    await act(async () => button.click());
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(node.querySelector('[role="status"]')?.textContent).toContain('entrées et les sorties');
    await act(async () => root.unmount()); node.remove();
  });

  it('persists each new step including the inserted previews across refreshes', () => {
    for (let step = 0; step < WELCOME_STEP_COUNT; step++) {
      setWelcomeStep(step);
      expect(getWelcomeStep()).toBe(step);
    }
    setWelcomeStep(999);
    expect(getWelcomeStep()).toBe(WELCOME_FINAL_STEP);
    setWelcomeStep(-5);
    expect(getWelcomeStep()).toBe(0);
  });

  it('migrates old comparison and final indices without losing their place', () => {
    localStorage.setItem(WELCOME_STEP_KEY, '3');
    expect(getWelcomeStep()).toBe(WELCOME_COMPARE_STEP);
    localStorage.setItem(WELCOME_STEP_KEY, '4');
    expect(getWelcomeStep()).toBe(WELCOME_FINAL_STEP);
    localStorage.setItem(WELCOME_STEP_KEY, '2');
    expect(getWelcomeStep()).toBe(WELCOME_PREVIEW_START);
  });

  it('does not reopen completed installs and supports explicitly replaying the guide', () => {
    markWelcomeCompleted();
    expect(isWelcomeCompleted()).toBe(true);
    resetWelcome();
    expect(isWelcomeCompleted()).toBe(false);
    expect(getWelcomeStep()).toBe(0);
  });

  it('keeps previous and next callbacks separate', () => {
    const previous = vi.fn();
    const next = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    act(() => root.render(createElement(WelcomePreview, { index: 0, onPrevious: previous, onNext: next })));
    const buttons = container.querySelectorAll<HTMLButtonElement>('.welcome-nav button');
    act(() => buttons[0].click());
    expect(previous).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
    act(() => buttons[1].click());
    expect(next).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    container.remove();
  });
});
