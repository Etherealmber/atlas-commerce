// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { WelcomePreview } from '../components/WelcomePreview';
import Welcome from '../pages/Welcome';
import { MemoryRouter } from 'react-router-dom';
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
  it('keeps the same footer while choosing theme, density and preview', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('atlas_welcome_completed', 'false');
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const node = document.createElement('div'); document.body.appendChild(node); const root = createRoot(node);
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(Welcome))));
    const next = node.querySelector<HTMLButtonElement>('.wf-next')!;
    await act(async () => next.click());
    expect(node.querySelector('.wf-next')).toBe(next);
    const dark = [...node.querySelectorAll<HTMLButtonElement>('.wf-theme')].find(b => b.textContent?.includes('Sombre'))!;
    await act(async () => dark.click());
    expect(dark.getAttribute('aria-pressed')).toBe('true');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    const compact = [...node.querySelectorAll<HTMLButtonElement>('.wf-density-options button')].find(b => b.textContent?.includes('Compacte'))!;
    await act(async () => compact.click()); expect(compact.getAttribute('aria-pressed')).toBe('true');
    await act(async () => next.click()); expect(node.querySelector('.wf-next')).toBe(next);
    expect(node.textContent).toContain('DONNÉES FICTIVES');
    await act(async () => next.click()); expect(node.textContent).toContain('Etherealmber'); expect(node.textContent).toContain('Loxdpsy');
    expect(node.querySelectorAll('.welcome-credits-project')).toHaveLength(3);
    await act(async () => root.unmount()); node.remove(); document.documentElement.removeAttribute('data-theme');
  });
  it('lets users explore fictitious dashboard, products, search, filters and details without network access', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const fetch = vi.spyOn(globalThis, 'fetch'); const node = document.createElement('div'); document.body.appendChild(node); const root = createRoot(node);
    await act(async () => root.render(createElement(WelcomePreview)));
    expect(node.textContent).toContain('DONNÉES FICTIVES');
    const button = (text: string) => [...node.querySelectorAll('button')].find(b => b.textContent?.includes(text))!;
    await act(async () => button('Produits').click()); expect(node.textContent).toContain('Marbre blanc');
    await act(async () => button('Stock bas').click()); expect(node.textContent).toContain('Carrelage sable'); expect(node.textContent).not.toContain('Marbre blanc');
    await act(async () => button('Carrelage sable').click()); expect(node.querySelector('[aria-label="Historique du produit"]')?.textContent).toContain('Historique des mouvements');
    expect(node.textContent).toContain('Réapprovisionnement');
    await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="Agrandir l’image du produit"]')!.click());
    expect(node.querySelector('[aria-label="Image de Carrelage sable"] svg')).not.toBeNull();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(node.querySelector('[aria-label="Image de Carrelage sable"]')).toBeNull();
    await act(async () => node.querySelector<HTMLButtonElement>('.wp-back')!.click()); expect(node.textContent).toContain('Carrelage sable');
    await act(async () => button('Ventes').click()); expect(node.textContent).toContain('Dernières ventes');
    await act(async () => button('Solde').click()); expect(node.textContent).toContain('Transactions récentes');
    await act(async () => button('Sorties').click()); expect(node.textContent).toContain('Achat fournisseur'); expect(node.textContent).not.toContain('Vente comptoir');
    await act(async () => button('Factures').click()); expect(node.textContent).toContain('Factures récentes');
    await act(async () => button('Factures ouvertes').click()); expect(node.textContent).not.toContain('FA-2026-047');
    await act(async () => button('FA-2026-048').click()); expect(node.querySelector('[role=status]')?.textContent).toContain('Facture fictive');
    expect(fetch).not.toHaveBeenCalled(); fetch.mockRestore(); await act(async () => root.unmount()); node.remove();
  });
  it('keeps phone preview theme and account interactions isolated', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    document.documentElement.setAttribute('data-theme', 'light');
    const node = document.createElement('div'); document.body.appendChild(node); const root = createRoot(node);
    await act(async () => root.render(createElement(WelcomePreview, { phone: true })));
    const click = async (selector: string) => { await act(async () => node.querySelector<HTMLButtonElement>(selector)!.click()); };
    expect(node.querySelector('.wp-phone-dock')).not.toBeNull();
    await click('[aria-label="Mode sombre de l’aperçu"]');
    expect(node.querySelector('.wp-demo')?.getAttribute('data-preview-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    await click('[aria-label="Notifications fictives"]');
    expect(node.textContent).toContain('Stock bas · Carrelage sable');
    await click('.wp-popup-item'); expect(node.textContent).toContain('Vous êtes à jour');
    await click('[aria-label="Menu utilisateur fictif"]'); await click('.wp-popup-item');
    expect(node.querySelector('.wp-demo-page-name')?.textContent).toBe('Paramètres');
    await click('.wp-phone-dock [aria-label="Produits"]');
    expect(node.querySelector('.wp-demo-page-name')?.textContent).toBe('Produits');
    await act(async () => root.unmount()); node.remove(); document.documentElement.removeAttribute('data-theme');
  });

});
