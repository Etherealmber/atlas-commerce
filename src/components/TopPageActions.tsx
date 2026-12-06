import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Move page-level actions beside the floating dock only when they fit.
 * Without the desktop shell, or when space is tight, keep them in the page.
 */
export default function TopPageActions({ children, enabled = true }: { children: ReactNode; enabled?: boolean }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const widthHistory = useRef({ signature: '', maximum: 0 });

  // Re-evaluate docking when enabled state, slot target, or action children change,
  // and on container resize — never observe child hover/compact transitions directly.
  useLayoutEffect(() => {
    const actions = actionsRef.current;
    if (!actions) return;
    const slot = document.getElementById('desktop-catalog-actions');
    const column = slot?.closest('.ac-main-column') || slot?.parentElement;
    const dock = column?.querySelector<HTMLElement>('.ac-desktop-dock');
    const update = () => {
      let next: HTMLElement | null = null;
      let fit: 'wide' | 'icons' = 'wide';
      if (enabled && slot && column && dock && window.innerWidth >= 901) {
        const items = Array.from(actions.children) as HTMLElement[];
        const visible = items.filter(item => getComputedStyle(item).display !== 'none');
        const gap = parseFloat(getComputedStyle(actions).columnGap) || 0;
        const needed = visible.reduce((total, item) => {
          const style = getComputedStyle(item);
          return total + Math.max(item.getBoundingClientRect().width, item.scrollWidth)
            + (parseFloat(style.marginLeft) || 0) + (parseFloat(style.marginRight) || 0);
        }, 0) + Math.max(0, visible.length - 1) * gap;
        const signature = visible.map(item => `${item.tagName}:${item.textContent}:${item.getAttribute('aria-label') || ''}`).join('|');
        if (widthHistory.current.signature !== signature) widthHistory.current = { signature, maximum: 0 };
        widthHistory.current.maximum = Math.max(widthHistory.current.maximum, needed);
        const columnWidth = column.getBoundingClientRect().width;
        const dockWidth = Math.max(460, dock.getBoundingClientRect().width);
        const available = columnWidth / 2 - dockWidth / 2 - 40;
        const minAvailable = target === slot ? 180 : 220;
        // Labelled width (max ever measured for this action set) vs. icon-only width.
        const wide = widthHistory.current.maximum;
        const iconsOnly = visible.reduce((total, item) => total + (item.matches('button:not(.tpa-keep-wide), a:not(.tpa-keep-wide)') && !!item.querySelector('svg') ? 40 : Math.max(item.getBoundingClientRect().width, item.scrollWidth)), 0) + Math.max(0, visible.length - 1) * gap + 16;
        if (needed > 0 && columnWidth > 0) {
          if (available >= Math.max(minAvailable, wide + 16)) { next = slot; fit = 'wide'; }
          else if (available >= Math.max(minAvailable, iconsOnly)) { next = slot; fit = 'icons'; }
        }
      }
      // Never let docked actions run under the centred title pill: when the labelled
      // bar is too wide, the slot switches to its icon-only (hover-to-reveal) mode.
      if (actions.contains(document.activeElement) && (next !== target || (slot?.getAttribute('data-tpa-fit') === 'icons') !== (next === slot && fit === 'icons'))) return;
      if (slot) {
        if (next && fit === 'icons') slot.setAttribute('data-tpa-fit', 'icons');
        else slot.removeAttribute('data-tpa-fit');
      }
      // Do not move a focused control out from under the keyboard user.
      setTarget(previous => previous === next ? previous : next);
    };
    update();
    window.addEventListener('resize', update);
    actions.addEventListener('focusout', update);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    if (column) observer?.observe(column);
    return () => {
      slot?.removeAttribute('data-tpa-fit');
      window.removeEventListener('resize', update);
      actions.removeEventListener('focusout', update);
      observer?.disconnect();
    };
  }, [enabled, target, children]);

  const content = <div ref={actionsRef} className="dock-page-actions top-page-actions">{children}</div>;
  return <><span hidden className="dock-actions-placeholder" data-docked={!!target} />{target ? createPortal(content, target) : content}</>;
}
