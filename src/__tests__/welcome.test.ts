// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { WelcomePreview } from '../components/WelcomePreview';
import { WelcomeThemePreview } from '../components/WelcomeThemePreview';
import { WELCOME_FINAL_STEP, WELCOME_PREVIEW_START, WELCOME_STEP_COUNT, WELCOME_STEP_KEY, getWelcomeStep, setWelcomeStep, resetWelcome, markWelcomeCompleted, isWelcomeCompleted } from '../lib/welcome';

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { vi.unstubAllGlobals(); });
describe('focused welcome', () => {
  it('has four steps and preserves old in-progress users at the nearest relevant screen', () => {
    expect(WELCOME_STEP_COUNT).toBe(4); expect(WELCOME_FINAL_STEP).toBe(3);
    localStorage.setItem('atlas_welcome_layout', 'capture-steps-v2');
    for (const [old, expected] of [[0,0],[1,1],[2,2],[8,2],[9,3],[11,3]]) { localStorage.setItem(WELCOME_STEP_KEY, String(old)); expect(getWelcomeStep()).toBe(expected); }
    localStorage.removeItem('atlas_welcome_layout'); localStorage.setItem(WELCOME_STEP_KEY, '3'); expect(getWelcomeStep()).toBe(WELCOME_FINAL_STEP);
    for (let n = 0; n < WELCOME_STEP_COUNT; n++) { setWelcomeStep(n); expect(getWelcomeStep()).toBe(n); }
    setWelcomeStep(999); expect(getWelcomeStep()).toBe(WELCOME_FINAL_STEP);
    markWelcomeCompleted(); expect(isWelcomeCompleted()).toBe(true); resetWelcome(); expect(isWelcomeCompleted()).toBe(false); expect(getWelcomeStep()).toBe(0);
  });
  it('renders visual light, dark and system samples without screenshots', () => {
    for (const mode of ['light','dark','system'] as const) {
      const html = renderToStaticMarkup(createElement(WelcomeThemePreview, { mode }));
      expect(html).toContain(`data-theme-preview="${mode}"`); expect(html).not.toContain('<img');
      if (mode === 'system') expect(html).toContain('welcome-theme-mock--dark');
    }
    for (const file of ['src/pages/Welcome.tsx','src/components/WelcomePreview.tsx','src/components/WelcomeThemePreview.tsx','src/mobile/PhoneWelcome.tsx']) expect(readFileSync(file, 'utf8')).not.toContain('/shots/');
    expect(WELCOME_PREVIEW_START).toBe(2);
  });
  it('lets users explore fictitious dashboard, products, search, filters and details without network access', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const fetch = vi.spyOn(globalThis, 'fetch'); const node = document.createElement('div'); document.body.appendChild(node); const root = createRoot(node);
    await act(async () => root.render(createElement(WelcomePreview)));
    expect(node.textContent).toContain('DONNÉES FICTIVES');
    const button = (text: string) => [...node.querySelectorAll('button')].find(b => b.textContent?.includes(text))!;
    await act(async () => button('Produits').click()); expect(node.textContent).toContain('Marbre blanc');
    await act(async () => button('Stock bas').click()); expect(node.textContent).toContain('Carrelage sable'); expect(node.textContent).not.toContain('Marbre blanc');
    await act(async () => button('Carrelage sable').click()); expect(node.querySelector('[role=status]')?.textContent).toContain('Fiche fictive');
    await act(async () => button('Ventes').click()); expect(node.textContent).toContain('Dernières ventes');
    expect(fetch).not.toHaveBeenCalled(); fetch.mockRestore(); await act(async () => root.unmount()); node.remove();
  });
});
