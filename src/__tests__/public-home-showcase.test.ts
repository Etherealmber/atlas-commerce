// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import Home from '../pages/Home';

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); vi.unstubAllGlobals(); });

it('keeps platform links and clearly labels the demonstration screenshots', async () => {
  await act(async () => { root.render(createElement(MemoryRouter, { children: createElement(Home) })); await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(host.querySelector('.hm-skip')?.getAttribute('href')).toBe('#contenu');
  const cards = host.querySelectorAll('#plateformes .hm-platform-card');
  expect(cards).toHaveLength(3);
  expect(cards[0].querySelector('a')?.getAttribute('href')).toBe('/login');
  expect(cards[1].querySelector('a')?.getAttribute('href')).toBe('/android');
  expect(cards[2].querySelector('a')?.getAttribute('href')).toBe('/desktop');
  expect(cards[0].textContent).toContain('Web mobile · données fictives');
  expect(cards[1].textContent).toContain('Web mobile · données fictives');
  expect(cards[2].textContent).toContain('Web sur ordinateur · données fictives');
  expect(host.querySelector('#features')).not.toBeNull();
  expect(host.querySelector('#faq details')).not.toBeNull();
});

it('keeps the mobile download split toggle narrow and its main action flexible', () => {
  const css = readFileSync('src/App.css', 'utf8');
  expect(css).toMatch(/\.hm-cta \.public-download-main\s*\{[^}]*flex:\s*1 1 auto/s);
  expect(css).toMatch(/\.hm-cta \.public-download-toggle\s*\{[^}]*flex:\s*0 0 48px;\s*width:\s*48px\s*!important/s);
});

it('shows section content when IntersectionObserver is unavailable', async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  await act(async () => { root.render(createElement(MemoryRouter, { children: createElement(Home) })); });
  const reveals = [...host.querySelectorAll('.rise')];
  expect(reveals.length).toBeGreaterThan(0);
  expect(reveals.every(element => element.classList.contains('is-in'))).toBe(true);
});

it('builds the feature cards from live app UI — no screenshots, no photos', async () => {
  await act(async () => { root.render(createElement(MemoryRouter, { children: createElement(Home) })); });
  const live = [...host.querySelectorAll('#features .hm-fx.hm-live')];
  expect(live).toHaveLength(5);
  for (const card of live) {
    expect(card.getAttribute('role')).toBe('img');
    expect(card.getAttribute('aria-label')).toMatch(/fictiv/);
    expect(card.querySelector('img')).toBeNull();
    expect(card.querySelector('.hm-live-inner')?.getAttribute('aria-hidden')).toBe('true');
  }
  expect(host.querySelector('#features .hm-fx-shot')).toBeNull();
  expect(host.querySelector('#features img[src*="/shots/"]')).toBeNull();
  // Same app pieces: product cards with stock chips, §8 status badges, agent bubbles.
  expect(host.querySelectorAll('#features .hl-pcard')).toHaveLength(2);
  expect(host.querySelector('#features .hl-badge.is-warning')?.textContent).toBe('Partielle');
  expect(host.querySelector('#features .hl-bubble.is-user')?.textContent).toContain('ventes');
  // No hand-drawn SVG chart or fake window chrome left on the page.
  expect(host.querySelector('#features svg[viewBox="0 0 220 68"]')).toBeNull();
  expect(host.querySelector('.hm-window-bar')).toBeNull();
  expect(host.querySelector('.hm-window img')?.getAttribute('src')).toBe('/shots/site-dashboard-light.webp');
  expect(host.querySelector('.hm-start')?.getAttribute('href')).toBe('/login');
  const split = host.querySelector('.hm-cta .public-download-split')!;
  const toggle = split.querySelector<HTMLButtonElement>('.public-download-toggle')!;
  expect(split.querySelector('.public-download-main')).not.toBeNull();
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(split.querySelectorAll('[role="menuitem"]')).toHaveLength(4);
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelectorAll('.hm-steps li')).toHaveLength(3);
});

it('places working primary actions in an Atlas receipt and labels the web version', async () => {
  await act(async () => root.render(createElement(MemoryRouter, { children: createElement(Home) })));
  const receipt = host.querySelector('.atlas-download-receipt')!;
  expect(receipt.querySelector('h1')?.textContent).toContain('Votre commerce');
  expect(receipt.querySelector('.hm-start')?.getAttribute('href')).toBe('/login');
  expect(receipt.querySelector('.public-download-main')).not.toBeNull();
  expect(receipt.textContent).toContain('Version web');
  await act(async () => receipt.querySelector<HTMLButtonElement>('.public-download-toggle')!.click());
  expect(receipt.querySelector('[role=menu]')).not.toBeNull();
});

it('layers the receipt with the home product preview and provides responsive theme styling', async () => {
  await act(async () => root.render(createElement(MemoryRouter, { children: createElement(Home) })));
  const stage = host.querySelector('.hm-hero-split')!;
  expect(stage.querySelector('.atlas-download-receipt')).not.toBeNull();
  expect(stage.querySelector('.hm-showcase img')).not.toBeNull();
  const css = readFileSync('src/components/download-receipt.css', 'utf8');
  expect(css).toContain('--receipt-bg: #f4f4f5');
  expect(css).toContain('html[data-theme="dark"] body .atlas-download-receipt');
  expect(css).toContain('grid-column: 1 / 6; grid-row: 1');
  expect(css).toContain('grid-column: 3 / 13; grid-row: 1');
  expect(css).toContain('@media (max-width: 850px)');
  expect(css).toContain('prefers-reduced-motion: reduce');
});


it('keeps the hero phone zoom fitted to its image instead of stretched by old insets', async () => {
  await act(async () => { root.render(createElement(MemoryRouter, { children: createElement(Home) })); });
  const phone = host.querySelector<HTMLButtonElement>('button.hm-phone-shot')!;
  expect(phone.classList.contains('ghost')).toBe(true);
  const css = readFileSync('src/components/download-receipt.css', 'utf8');
  expect(css).toMatch(/\.hm-showcase \.hm-phone-shot \{[^}]*bottom:\s*auto;[^}]*height:\s*auto/s);
  expect(css).toMatch(/\.hm-phone-shot img \{[^}]*height:\s*auto/s);
});

it('centers the home receipt and caption while preserving the overlap and dark language contrast', () => {
  const receiptCss = readFileSync('src/components/download-receipt.css', 'utf8');
  const darkCss = readFileSync('src/styles/dark-force.css', 'utf8');
  expect(receiptCss).toMatch(/\.home-landing \.hm-hero-split\s*\{[^}]*align-items:\s*center;[^}]*margin-inline:\s*auto/s);
  expect(receiptCss).toMatch(/\.home-landing \.hm-hero-split > \.atlas-download-receipt\s*\{[^}]*margin-top:\s*0/s);
  expect(receiptCss).toMatch(/\.home-landing \.hm-shot-caption\s*\{[^}]*text-align:\s*center/s);
  expect(darkCss).toMatch(/public-lang-btn[^{}]*\.public-lang-code\s*\{[^}]*-webkit-text-fill-color:\s*#e4e4e7/s);
});

it('centers both hero stages and keeps the comparison heading readable on light pages', () => {
  const receipt = readFileSync('src/components/download-receipt.css', 'utf8');
  const workflow = readFileSync('src/components/workflow-timer.css', 'utf8');
  expect(receipt).toContain('.home-landing .hm-hero-split { max-width: 1240px; }');
  expect(receipt).toMatch(/\.desktop-landing \.dl-ed-hero-grid:has\(> \.atlas-download-receipt\)\s*\{[^}]*margin-inline:\s*auto;\s*align-items:\s*center/s);
  expect(receipt).toMatch(/\.desktop-landing \.dl-ed-visual--desktop \.dl-ed-visual-inner\s*\{[^}]*padding:/s);
  expect(workflow).toMatch(/html\[data-theme="light"\][^{]*\.workflow-comparison > h2[^{]*\{[^}]*color:\s*#27272a\s*!important;\s*-webkit-text-fill-color:\s*#27272a/s);
});
