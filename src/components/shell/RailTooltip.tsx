import { useEffect, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';

type Tip = { label: string; x: number; y: number; rtl: boolean };

/** A viewport-level label avoids clipping by the rail's scroll container. */
export function RailTooltip({ rail }: { rail: RefObject<HTMLElement | null> }) {
  const [tip, setTip] = useState<Tip | null>(null);
  useEffect(() => {
    const el = rail.current;
    if (!el) return;
    let shown: HTMLAnchorElement | null = null;
    const linkFor = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLAnchorElement>('a[data-tooltip]') : null;
    const show = (link: HTMLAnchorElement | null) => {
      if (!link || !el.contains(link) || !window.matchMedia('(min-width: 961px)').matches) return;
      const rect = link.getBoundingClientRect();
      const rtl = document.documentElement.dir === 'rtl';
      const label = link.querySelector('.nav-label')?.textContent?.trim() || link.dataset.tooltip;
      if (!label) return;
      shown = link;
      setTip({ label, x: rtl ? rect.left - 12 : rect.right + 12, y: Math.max(24, Math.min(window.innerHeight - 24, rect.top + rect.height / 2)), rtl });
    };
    const onPointerOver = (event: PointerEvent) => { if (event.pointerType !== 'touch') show(linkFor(event.target)); };
    const onPointerOut = (event: PointerEvent) => {
      const link = linkFor(event.target);
      if (link && link === shown && !(event.relatedTarget instanceof Node && link.contains(event.relatedTarget))) { shown = null; setTip(null); }
    };
    const onFocus = (event: FocusEvent) => show(linkFor(event.target));
    const onBlur = (event: FocusEvent) => { if (linkFor(event.target) === shown) { shown = null; setTip(null); } };
    const hide = () => { shown = null; setTip(null); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') hide(); };
    el.addEventListener('click', hide);
    el.addEventListener('pointerover', onPointerOver);
    el.addEventListener('pointerout', onPointerOut);
    el.addEventListener('focusin', onFocus);
    el.addEventListener('focusout', onBlur);
    el.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    window.addEventListener('atlas-focus-overlay-closed', hide);
    document.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('click', hide);
      el.removeEventListener('pointerover', onPointerOver);
      el.removeEventListener('pointerout', onPointerOut);
      el.removeEventListener('focusin', onFocus);
      el.removeEventListener('focusout', onBlur);
      el.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      window.removeEventListener('atlas-focus-overlay-closed', hide);
      document.removeEventListener('keydown', onKey);
    };
  }, [rail]);
  if (!tip || typeof document === 'undefined') return null;
  return createPortal(<div className={`desktop-rail-tooltip${tip.rtl ? ' is-rtl' : ''}`} style={{ left: tip.x, top: tip.y }} aria-hidden="true">{tip.label}</div>, document.body);
}
