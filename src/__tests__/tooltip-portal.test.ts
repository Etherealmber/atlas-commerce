// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { installTooltipPortal } from '../lib/tooltipPortal';

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

it('renders the full tooltip label in a viewport portal outside the clipping table wrapper', () => {
  installTooltipPortal();
  const label = 'Plus d’actions pour cette entrée';
  document.body.innerHTML = `<div class="table-wrap" style="overflow:hidden"><button id="more" data-tooltip="${label}"><span>…</span></button></div>`;
  const button = document.getElementById('more')!;
  button.dispatchEvent(new Event('pointerover', { bubbles: true }));

  const tip = document.body.querySelector<HTMLElement>('.ac-floating-tooltip');
  expect(tip).toBeTruthy();
  expect(tip?.textContent).toBe(label);
  expect(tip?.getAttribute('role')).toBe('tooltip');
  expect(tip?.closest('.table-wrap')).toBeNull();
  expect(button.closest('.table-wrap')?.contains(tip!)).toBe(false);

  button.dispatchEvent(new Event('pointerout', { bubbles: true }));
  expect(document.body.querySelector('.ac-floating-tooltip')).toBeNull();
});

it('clamps tooltips to the viewport and flips them when the preferred side has no room', () => {
  installTooltipPortal();
  document.body.innerHTML = '<button id="corner" data-tooltip="Plus d’actions pour Client Atlas"></button>';
  const button = document.getElementById('corner')!;
  button.getBoundingClientRect = () => ({
    left: 0, right: 40, top: 2, bottom: 42, width: 40, height: 40, x: 0, y: 2, toJSON: () => ({}),
  });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 200 });
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() { return this.classList?.contains('ac-floating-tooltip') ? 200 : 0; },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() { return this.classList?.contains('ac-floating-tooltip') ? 40 : 0; },
  });
  try {
    button.dispatchEvent(new Event('pointerover', { bubbles: true }));
    const tip = document.body.querySelector<HTMLElement>('.ac-floating-tooltip')!;
    expect(tip.textContent).toBe('Plus d’actions pour Client Atlas');
    expect(tip.style.left).toBe('8px');
    expect(tip.style.top).toBe('50px');
  } finally {
    if (width) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', width);
    if (height) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
    button.dispatchEvent(new Event('pointerout', { bubbles: true }));
  }
});
