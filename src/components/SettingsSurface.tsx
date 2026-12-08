import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router-dom';
import { X } from 'lucide-react';

/** Desktop settings uses a route-backed dialog; narrow layouts keep their existing page. */
export default function SettingsSurface({ children }: { children: ReactNode }) {
  const [desktop, setDesktop] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 961px)').matches);
  const location = useLocation();
  const candidate = (location.state as { settingsReturnTo?: unknown } | null)?.settingsReturnTo;
  const returnTo = useRef(typeof candidate === 'string' && candidate.startsWith('/') && !candidate.startsWith('//') && !candidate.includes('\\') && !Array.from(candidate).some(char => char.charCodeAt(0) < 32) && !/^\/settings(?:[/?#]|$)/.test(candidate) ? candidate : '/dashboard');
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const query = window.matchMedia('(min-width: 961px)');
    const update = () => setDesktop(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!desktop) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      const surface = panel.current;
      if (!surface) return;
      // Settings has its own nested dialogs and portal-based confirmations.
      const nested = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]'))
        .some(el => el !== surface && el.getClientRects().length > 0);
      if (nested) return;
      if (event.key === 'Escape') { event.preventDefault(); close.current?.click(); return; }
      if (event.key !== 'Tab') return;
      const items = Array.from(surface.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')).filter(el => el.getClientRects().length > 0);
      if (!items.length) { event.preventDefault(); surface.focus(); return; }
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !surface.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !surface.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); if (previous?.isConnected) previous.focus(); };
  }, [desktop]);
  if (!desktop || typeof document === 'undefined') return <>{children}</>;
  const root = document.getElementById('root');
  if (!root) return <>{children}</>;
  return createPortal(
    <div className="settings-surface-overlay">
      <div ref={panel} className="settings-surface" data-settings-surface role="dialog" aria-modal="true" aria-label="Paramètres" tabIndex={-1}>
        <Link ref={close} className="settings-surface-close" to={returnTo.current} aria-label="Fermer les paramètres" title="Fermer les paramètres"><X size={20} aria-hidden="true" /></Link>
        {children}
      </div>
    </div>, root,
  );
}
