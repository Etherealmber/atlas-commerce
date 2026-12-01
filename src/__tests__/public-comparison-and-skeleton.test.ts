// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import ExcelComparison from '../components/ExcelComparison';
import PageSkeleton from '../components/PageSkeleton';

it('presents an accessible, sourced comparison without fabricated benchmark results', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ExcelComparison)));
    expect(host.querySelectorAll('thead th')).toHaveLength(4);
    expect(host.textContent).toContain('Microsoft Office');
    expect(host.querySelectorAll('tbody th[scope="row"]')).toHaveLength(5);
    expect(host.textContent).toContain('Excel pour le web gratuit');
    expect(host.textContent).toContain('Aucune mesure de vitesse');
    expect(host.querySelector('a[href^="https://support.microsoft.com/"]')).not.toBeNull();
    expect(host.querySelector('[role="region"]')?.getAttribute('tabindex')).toBe('0');
    await act(async () => root.render(createElement(PageSkeleton, { variant: 'landing-support' })));
    expect(host.querySelector('[aria-busy="true"] .lp-skel-support')).not.toBeNull();
    expect(host.querySelector('.lp-skel-ticket')).toBeNull();
    const app = readFileSync('src/App.tsx', 'utf8');
    expect(app.slice(app.indexOf('function SupportRoute()'), app.indexOf('/** /privacy'))).toContain('variant="landing-support"');
    const css = readFileSync('src/components/download-receipt.css', 'utf8');
    expect(css).toContain('grid-row: 2'); expect(css).toContain('atlas-receipt-arrive'); expect(css).toContain('prefers-reduced-motion: reduce');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('uses a phone-free desktop loading composition', async () => {
  const el = document.createElement('div'); document.body.appendChild(el);
  const r = createRoot(el);
  await act(async () => r.render(createElement(PageSkeleton, { variant: 'landing-desktop' })));
  expect(el.querySelector('.lp-skel-composition--desktop')).not.toBeNull();
  expect(el.querySelector('.lp-skel-phone')).toBeNull();
  await act(async () => r.unmount()); el.remove();
});
