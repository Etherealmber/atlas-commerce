// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { installTooltipPortal } from '../lib/tooltipPortal';

afterEach(() => {
  document.body.innerHTML = '';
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
