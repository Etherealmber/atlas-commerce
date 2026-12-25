/**
 * Viewport-level tooltips for `[data-tooltip]` controls.
 *
 * Table wrappers use `overflow: hidden` and sticky headers create stacking
 * layers, so a CSS pseudo-element gets clipped or stays behind the header.
 * The label is rendered in a body portal with full wrapping and clamped to
 * the viewport instead.
 */

let installed = false;

export function installTooltipPortal(): void {
  if (installed || typeof document === 'undefined' || typeof window === 'undefined') return;
  installed = true;

  let shown: Element | null = null;
  let tip: HTMLDivElement | null = null;

  const remove = () => {
    shown = null;
    tip?.remove();
    tip = null;
  };

  const targetFor = (node: EventTarget | null): Element | null => {
    if (!(node instanceof Element)) return null;
    if (node.closest('.sidebar nav a[data-tooltip], .desktop-rail-tooltip')) return null;
    const el = node.closest('[data-tooltip]');
    // A tooltip must not cover the menu that its own button just opened.
    if (el && el.getAttribute('aria-expanded') === 'true') return null;
    return el;
  };

  const place = (el: Element) => {
    const label = (el.getAttribute('data-tooltip') || '').trim();
    if (!label) return;
    if (shown && tip && shown !== el) remove();
    shown = el;
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'ac-floating-tooltip';
      tip.setAttribute('role', 'tooltip');
      tip.setAttribute('aria-hidden', 'true');
      document.body.appendChild(tip);
    }
    tip.textContent = label;
    const rect = el.getBoundingClientRect();
    const margin = 8;
    const gap = 8;
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    let left = rect.left + rect.width / 2 - width / 2;
    left = Math.min(Math.max(left, margin), maxLeft);
    let top = rect.top - height - gap;
    if (top < margin) top = rect.bottom + gap;
    const maxTop = Math.max(margin, window.innerHeight - height - margin);
    top = Math.min(Math.max(top, margin), maxTop);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  };

  const onOver = (event: Event) => {
    const el = targetFor(event.target);
    if (el) place(el);
  };

  const onOut = (event: Event) => {
    const el = targetFor(event.target);
    if (!el || el !== shown) return;
    const related = (event as MouseEvent).relatedTarget;
    if (related instanceof Node && el.contains(related)) return;
    remove();
  };

  const onFocusIn = (event: Event) => {
    const el = targetFor(event.target);
    if (el) place(el);
  };

  const onFocusOut = (event: Event) => {
    const el = targetFor(event.target);
    if (el && el === shown) remove();
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') remove();
  };

  document.addEventListener('pointerover', onOver, true);
  document.addEventListener('pointerout', onOut, true);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);
  document.addEventListener('click', remove, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', remove, true);
  window.addEventListener('resize', remove);
  window.addEventListener('atlas-focus-overlay-closed', remove);
}
