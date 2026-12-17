// @vitest-environment happy-dom
import { act, createElement, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { RailTooltip } from '../components/shell/RailTooltip';

function Fixture() {
  const rail = useRef<HTMLElement>(null);
  return createElement('div', null,
    createElement('aside', { ref: rail }, createElement('a', { href: '/products', 'data-tooltip': 'Products', 'aria-label': 'Products' }, createElement('span', { className: 'nav-label' }, 'Products'))),
    createElement(RailTooltip, { rail }));
}

describe('desktop rail labels', () => {
  it('shows a non-clipped label on pointer and focus, and dismisses it', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const host = document.createElement('div'); document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(Fixture)));
      const link = host.querySelector('a')!;
      link.getBoundingClientRect = () => ({ left: 10, right: 50, top: 50, bottom: 90, width: 40, height: 40, x: 10, y: 50, toJSON: () => ({}) });
      await act(async () => link.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
      const tooltip = document.body.querySelector<HTMLElement>('.desktop-rail-tooltip')!;
      expect(tooltip.textContent).toBe('Products');
      expect(tooltip.style.left).toBe('62px');
      expect(tooltip.getAttribute('aria-hidden')).toBe('true');
      expect(link.getAttribute('aria-label')).toBe('Products');
      await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      expect(document.body.querySelector('.desktop-rail-tooltip')).toBeNull();
      await act(async () => link.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
      expect(document.body.querySelector('.desktop-rail-tooltip')?.textContent).toBe('Products');
      await act(async () => link.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
      expect(document.body.querySelector('.desktop-rail-tooltip')).toBeNull();
      document.documentElement.dir = 'rtl';
      await act(async () => link.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
      const rtl = document.body.querySelector<HTMLElement>('.desktop-rail-tooltip')!;
      expect(rtl.classList.contains('is-rtl')).toBe(true);
      expect(rtl.style.left).toBe('-2px');
      await act(async () => window.dispatchEvent(new Event('atlas-focus-overlay-closed')));
      expect(document.body.querySelector('.desktop-rail-tooltip')).toBeNull();
    } finally {
      document.documentElement.dir = '';
      await act(async () => root.unmount());
      host.remove(); vi.unstubAllGlobals();
    }
  });
});
