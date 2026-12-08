import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, type Location } from 'react-router-dom';
import { X } from 'lucide-react';

/** Route-backed settings dialog; CSS adapts it without remounting the form. */
export default function SettingsSurface({ children, title = 'Paramètres', returnTo: returnTarget, restoredLocation }: { children: ReactNode; title?: string; returnTo?: string; restoredLocation?: Location }) {
  const location = useLocation();
  const candidate = returnTarget ?? (location.state as { settingsReturnTo?: unknown } | null)?.settingsReturnTo;
  const returnTo = useRef(typeof candidate === 'string' && candidate.startsWith('/') && !candidate.startsWith('//') && !candidate.includes('\\') && !Array.from(candidate).some(char => char.charCodeAt(0) < 32) && !/^\/settings(?:[/?#]|$)/.test(candidate) ? candidate : '/dashboard');
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const bodyOverflow = document.body.style.overflow;
    const htmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    close.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      const surface = panel.current;
      if (!surface) return;
      // Settings has its own nested dialogs and portal-based confirmations.
      const nested = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]'))
        .some(el => el !== surface && el.getClientRects().length > 0);
      if (nested) return;
      if (event.key === 'Escape') {
        if (surface.querySelector('.atlas-focus-sidebar.is-mobile-open')) return;
        event.preventDefault(); close.current?.click(); return;
      }
      if (event.key !== 'Tab') return;
      const items = Array.from(surface.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')).filter(el => el.getClientRects().length > 0);
      if (!items.length) { event.preventDefault(); surface.focus(); return; }
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !surface.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !surface.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = bodyOverflow; document.documentElement.style.overflow = htmlOverflow; if (previous?.isConnected) previous.focus({ preventScroll: true }); window.dispatchEvent(new Event('atlas-focus-overlay-closed')); };
  }, []);
  if (typeof document === 'undefined') return <>{children}</>;
  const root = document.getElementById('root');
  if (!root) return <>{children}</>;
  return createPortal(
    <div className="settings-surface-overlay">
      <div ref={panel} className="settings-surface" data-settings-surface role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <Link ref={close} className="settings-surface-close" to={returnTo.current} state={restoredLocation ? { restoredFocusLocation: restoredLocation } : undefined} aria-label={title === 'Paramètres' ? 'Fermer les paramètres' : `Fermer ${title}`} title={title === 'Paramètres' ? 'Fermer les paramètres' : `Fermer ${title}`}><X size={20} aria-hidden="true" /></Link>
        {children}
      </div>
    </div>, root,
  );
}
