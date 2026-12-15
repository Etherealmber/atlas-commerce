import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Bot, FilePlus2, PackagePlus, Search } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SidebarBrandLogo } from '../brand/SidebarBrandLogo';

type SidebarQuickActionsProps = {
  isCollapsed: boolean;
  subtitle?: string;
  canCreateInvoice: boolean;
  canCreateProduct: boolean;
  onCloseMobile?: () => void;
};

type MenuPosition = Pick<CSSProperties, 'top' | 'left' | 'width'>;

/** The brand mark is a quick-command trigger, not a Dashboard link. */
export default function SidebarQuickActions({
  isCollapsed,
  subtitle,
  canCreateInvoice,
  canCreateProduct,
  onCloseMobile,
}: SidebarQuickActionsProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const requestSequence = useRef(0);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition>({ top: 0, left: 16, width: 280 });

  const updatePosition = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.max(0, Math.min(280, window.innerWidth - 32));
    const rtl = document.documentElement.dir === 'rtl';
    const desiredLeft = rtl ? rect.left - width - 10 : rect.right + 10;
    const left = Math.max(16, Math.min(desiredLeft, window.innerWidth - width - 16));
    setPosition({ top: Math.max(12, rect.bottom + 8), left, width });
  };

  useLayoutEffect(() => {
    if (open) updatePosition();
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') || []);
      if (!items.length) return;
      event.preventDefault();
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0
        : event.key === 'End' ? items.length - 1
          : event.key === 'ArrowDown' ? (current + 1 + items.length) % items.length
            : (current - 1 + items.length) % items.length;
      items[next].focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && (triggerRef.current?.contains(target) || menuRef.current?.contains(target))) return;
      setOpen(false);
    };
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  const closeMenu = () => setOpen(false);
  const openSearch = () => {
    closeMenu();
    onCloseMobile?.();
    window.dispatchEvent(new Event('atlas-search-open'));
  };
  const openAgent = () => {
    closeMenu();
    onCloseMobile?.();
    window.dispatchEvent(new CustomEvent('atlas-agent-open', { detail: { open: true } }));
  };
  const openCreatePage = (kind: 'new-invoice' | 'new-product') => {
    closeMenu();
    onCloseMobile?.();
    const id = `${Date.now()}-${++requestSequence.current}`;
    const mode = new URLSearchParams(location.search).get('mode');
    const path = kind === 'new-invoice' ? '/invoices' : '/products';
    navigate(mode ? `${path}?mode=${encodeURIComponent(mode)}` : path, {
      state: { atlasQuickAction: kind, atlasQuickActionId: id },
    });
  };

  const menu = open && typeof document !== 'undefined' ? createPortal(
    <div
      ref={menuRef}
      id="atlas-quick-actions-menu"
      className="atlas-quick-actions-menu"
      role="menu"
      aria-label="Actions rapides"
      style={position}
    >
      <p className="atlas-quick-actions-eyebrow">Actions rapides</p>
      <button type="button" role="menuitem" onClick={openSearch}><Search size={17} aria-hidden="true" /><span>Rechercher</span><kbd>⌘ K</kbd></button>
      {canCreateInvoice && <button type="button" role="menuitem" onClick={() => openCreatePage('new-invoice')}><FilePlus2 size={17} aria-hidden="true" /><span>Nouvelle facture</span></button>}
      {canCreateProduct && <button type="button" role="menuitem" onClick={() => openCreatePage('new-product')}><PackagePlus size={17} aria-hidden="true" /><span>Nouveau produit</span></button>}
      <button type="button" role="menuitem" onClick={openAgent}><Bot size={17} aria-hidden="true" /><span>Atlas Agent</span></button>
    </div>,
    document.body,
  ) : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="sidebar-quick-actions-trigger"
        aria-label="Actions rapides"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="atlas-quick-actions-menu"
        title="Actions rapides"
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        onClick={() => setOpen(value => !value)}
      >
        <SidebarBrandLogo isCollapsed={isCollapsed} subtitle={subtitle} />
        <span className="sr-only">Ouvrir les actions rapides</span>
      </button>
      {menu}
    </>
  );
}
