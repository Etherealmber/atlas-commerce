import MobileBottomNav from './components/erp/MobileBottomNav';
import SessionHydrationGate from './components/SessionHydrationGate';
import { useEffect, useLayoutEffect, useState, useRef, Suspense } from 'react';
import { detailBackTarget } from './lib/detailBack';
import { ArrowLeft, ArrowRight, Bell, ChevronRight, ClipboardCheck, FileText, Package, Users } from 'lucide-react';
import { canOpenPhoneBalance, canOpenPhoneEmployees } from './mobile/PhoneDock';
import { BrowserRouter, Routes, Route, NavLink, Navigate, Link, Outlet, useNavigate, useLocation } from 'react-router-dom';
import SidebarQuickActions from './components/shell/SidebarQuickActions';
import { applyPageTitle, titleForPath } from './lib/pageTitle';
import { getLang, LANG_EVENT } from './i18n/core';
import Privacy from './pages/Privacy';
import Terms from './pages/Terms';
import Licenses from './pages/Licenses';
import AccessPage, { RoleGate } from './pages/AccessPage'
import { HttpErrorPage } from './pages/AccessPage';
import { isLoggedIn, getToken, logoutSession, getDisplayInitials, getDisplayName, getRole, canManageStock, canOfficeWork, canManagePayroll, canAccessInventoryOps, isStockRole, canSell } from './auth';
import { getDesktopBridge } from './lib/desktopBridge';
import { PublicSettingsTopbar } from './components/PublicChrome';
import FocusSidebar from './components/FocusSidebar';
import SettingsSurface from './components/SettingsSurface';
import { focusOverlayState, isFocusOverlayPath } from './lib/focusOverlay';
import GlobalSearchPanel from './components/GlobalSearchPanel';
import { startDestination } from './lib/startPage';
import { desktopLoginReturn } from './lib/desktopApproval';
import { AppDialogsProvider } from './components/AppDialogs';
import DesktopFirstRunSetup from './components/settings/DesktopFirstRunSetup';
import { lazyRetry } from './lib/lazyRetry';
const Login = lazyRetry(() => import('./pages/Login'));
const AtlasAgent = lazyRetry(() => import('./components/AtlasAgent'));
const PublicProductLabel = lazyRetry(() => import('./pages/PublicProductLabel'));
import { ErrorBoundary } from './components/ErrorBoundary';
import { isNativeApp } from './config';
import './App.css';
import './styles/theme.css';
import './styles/shell.css';

import AtlasLoadingBar from './components/AtlasLoadingBar';
import { isWelcomeCompleted } from './lib/welcome';
import { api } from './api';
import ScrollToTop from './components/ScrollToTop';
import PageTransition from './components/PageTransition';
import PageSkeleton, { AtlasAgentShimmerBody, type PageSkeletonVariant } from './components/PageSkeleton';
import OfflineBanner from './components/OfflineBanner';
import CookieConsent from './components/CookieConsent';
import { TopbarUserMenu } from './components/shell/TopbarUserMenu';
import { RailTooltip } from './components/shell/RailTooltip';
import { invalidateAvatarCache } from './lib/avatarCache';
import { useProfileWarm, useProfileTick } from './lib/useProfileWarm';
import { setTheme } from './theme';
import { DemoProvider, GatedDemoChrome } from './context/DemoContext';
const Welcome = lazyRetry(() => import('./pages/Welcome'));
const PhoneWelcome = lazyRetry(() => import('./mobile/PhoneWelcome'));

type NavBadges = {
  invoices_unpaid: number;
  vr_open: number;
  employees_pay_due: number;
  bills_unpaid: number;
  bills_receive: number;
  products_low: number;
  actions_pending: number;
  quotes_open: number;
};

const EMPTY_BADGES: NavBadges = {
  invoices_unpaid: 0,
  vr_open: 0,
  employees_pay_due: 0,
  bills_unpaid: 0,
  bills_receive: 0,
  products_low: 0,
  actions_pending: 0,
  quotes_open: 0,
};


function NavIcon({ d, paths }: { d?: string; paths?: string[] }) {
  const list = paths?.length ? paths : d ? [d] : [];
  return (
    <svg className="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {list.map((p, i) => (
        <path key={i} d={p} />
      ))}
    </svg>
  );
}

function NavCount({ n, tone = 'default' }: { n: number; tone?: 'default' | 'warn' | 'danger' }) {
  if (!n || n < 1) return null;
  const label = n > 99 ? '99+' : String(n);
  return (
    <span className={`nav-count nav-count-${tone}`} aria-label={`${n}`}>
      {label}
    </span>
  );
}

const Dashboard = lazyRetry(() => import('./pages/Dashboard'));
const ProductHistory = lazyRetry(() => import('./pages/ProductHistory'));
const Products = lazyRetry(() => import('./pages/Products'));
const DesktopScanHandoff = lazyRetry(() => import('./pages/DesktopScanHandoff'));
const LoginQr = lazyRetry(() => import('./pages/LoginQr'));
const LoginDesktop = lazyRetry(() => import('./pages/LoginDesktop'));
const LoginDesktopPhone = lazyRetry(() => import('./pages/LoginDesktopPhone'));
const DesktopChallengePilot = lazyRetry(() => import('./pages/DesktopChallengePilot'));
const EmailVerify = lazyRetry(() => import('./pages/EmailVerify'));
const Invoices = lazyRetry(() => import('./pages/Invoices'));
const InvoiceDetail = lazyRetry(() => import('./pages/InvoiceDetail'));
const Bills = lazyRetry(() => import('./pages/Bills'));
const Receipts = lazyRetry(() => import('./pages/Receipts'));
const QuickSale = lazyRetry(() => import('./pages/QuickSale'));
const QuickSaleDetail = lazyRetry(() => import('./pages/QuickSaleDetail'));
const Balance = lazyRetry(() => import('./pages/Balance'));
const CashShifts = lazyRetry(() => import('./pages/CashShifts'));
const Reports = lazyRetry(() => import('./pages/Reports'));
const InventoryOps = lazyRetry(() => import('./pages/InventoryOps'));
const Settings = lazyRetry(() => import('./pages/Settings'));
const Clients = lazyRetry(() => import('./pages/Clients'));
const Employees = lazyRetry(() => import('./pages/Employees'));
const Payroll = lazyRetry(() => import('./pages/Payroll'));
const Attendance = lazyRetry(() => import('./pages/Attendance'));
const Vendors = lazyRetry(() => import('./pages/Vendors'));
const Quotes = lazyRetry(() => import('./pages/Quotes'));
const Reimbursements = lazyRetry(() => import('./pages/Reimbursements'));
const About = lazyRetry(() => import('./pages/About'));
const Download = lazyRetry(() => import('./pages/Download'));
const Home = lazyRetry(() => import('./pages/Home'));
const DesktopPage = lazyRetry(() => import('./pages/Desktop'));
const SupportPage = lazyRetry(() => import('./pages/Support'));
const WhatsNew = lazyRetry(() => import('./pages/WhatsNew'));
const WhatsNewModal = lazyRetry(() => import('./components/WhatsNewModal'));
const GuidedOnboarding = lazyRetry(() => import('./components/GuidedOnboarding'));
const Actions = lazyRetry(() => import('./pages/Actions'));
const PhoneApp = lazyRetry(() => import('./mobile/PhoneApp'));

/** Prefetch page chunks and a few hot reads before the click lands. */
const PAGE_PREFETCHERS: Record<string, () => Promise<unknown>> = {
  '/dashboard': () => import('./pages/Dashboard'),
  '/products': () => import('./pages/Products'),
  '/actions': () => import('./pages/Actions'),
  '/clients': () => import('./pages/Clients'),
  '/employees': () => import('./pages/Employees'),
  '/payroll': () => import('./pages/Payroll'),
  '/attendance': () => import('./pages/Attendance'),
  '/vendors': () => import('./pages/Vendors'),
  '/quotes': () => import('./pages/Quotes'),
  '/quick-sale': () => import('./pages/QuickSale'),
  '/invoices': () => import('./pages/Invoices'),
  '/reimbursements': () => import('./pages/Reimbursements'),
  '/receipts': () => import('./pages/Receipts'),
  '/bills': () => import('./pages/Bills'),
  '/balance': () => import('./pages/Balance'),
  '/cash-shifts': () => import('./pages/CashShifts'),
  '/reports': () => import('./pages/Reports'),
  '/inventory-ops': () => import('./pages/InventoryOps'),
  '/settings': () => import('./pages/Settings'),
  '/about': () => import('./pages/About'),
  '/whats-new': () => import('./pages/WhatsNew'),
};

function prefetchPage(pathname: string): void {
  const path = pathname.replace(/\/+$/, '') || '/';
  const load = PAGE_PREFETCHERS[path === '/' ? '/dashboard' : path];
  if (load) void load().catch(() => {});
  try {
    if (path === '/' || path === '/dashboard') void api.getDashboard().catch(() => {});
    else if (path === '/products') void api.getProducts({ limit: 200, fields: 'desktop' }).catch(() => {});
    else if (path === '/actions') {
      void api.listMobileActions({ status: 'pending', limit: 100 }).catch(() => {});
      void api.getAlerts().catch(() => {});
    } else if (path === '/clients') void api.getClients().catch(() => {});
    else if (path === '/vendors') void api.getVendors().catch(() => {});
  } catch { /* prefetch is best-effort */ }
}




function PhonePageFallback() {
  return <PageSkeleton variant="phone" />;
}

function roleLabelFr(role: string | null | undefined) {
  if (role === 'owner') return 'Propriétaire';
  if (role === 'admin') return 'Admin';
  if (role === 'secretaire') return 'Secrétaire';
  if (role === 'stock') return 'Magasinier';
  return 'Utilisateur';
}




/** Login-shaped placeholder while the authentication chunk is being fetched. */
function LoginLoadingFallback() {
  return (
    <main className="atlas-login-loading" aria-busy="true" aria-describedby="atlas-login-loading-label">
      <span id="atlas-login-loading-label" className="sr-only" role="status">Chargement de la connexion…</span>
      <section className="atlas-login-loading__card" aria-hidden="true">
        <div className="atlas-login-loading__form">
          <div className="atlas-login-loading__lockup">
            <span className="atlas-login-loading__glyph">
              <span className="atlas-login-loading__mark" />
              <span className="atlas-login-loading__beam" />
            </span>
            <span className="atlas-login-loading__word">Atlas</span>
          </div>
          <div className="atlas-login-loading__heading">
            <span className="atlas-login-loading__bar atlas-login-loading__bar--title" />
            <span className="atlas-login-loading__bar atlas-login-loading__bar--subtitle" />
          </div>
          <div className="atlas-login-loading__fields">
            <div className="atlas-login-loading__field">
              <span className="atlas-login-loading__bar atlas-login-loading__bar--label" />
              <span className="atlas-login-loading__bar atlas-login-loading__bar--input" />
            </div>
            <div className="atlas-login-loading__field">
              <span className="atlas-login-loading__bar atlas-login-loading__bar--label" />
              <span className="atlas-login-loading__bar atlas-login-loading__bar--input" />
            </div>
          </div>
          <span className="atlas-login-loading__bar atlas-login-loading__bar--remember" />
          <span className="atlas-login-loading__bar atlas-login-loading__bar--challenge" />
          <span className="atlas-login-loading__bar atlas-login-loading__bar--submit" />
        </div>
        <aside className="atlas-login-loading__qr">
          <span className="atlas-login-loading__bar atlas-login-loading__bar--qr" />
          <span className="atlas-login-loading__bar atlas-login-loading__bar--qr-title" />
          <span className="atlas-login-loading__bar atlas-login-loading__bar--qr-copy" />
          <span className="atlas-login-loading__bar atlas-login-loading__bar--qr-button" />
        </aside>
      </section>
    </main>
  );
}

/** If already logged in, skip the login screen.
 * Prefer getToken() so the check remains correct even if a bundler
 * ever fails to keep the isLoggedIn binding in a split chunk.
 */
function LoginGate() {
  const loggedIn = typeof isLoggedIn === 'function' ? isLoggedIn() : !!getToken();
  if (loggedIn) {
    // v0.7.6 — déjà connecté : /login renvoie vers la page d'ouverture
    // choisie (tableau de bord par défaut), plus jamais vers la vitrine.
    return <Navigate to={desktopLoginReturn() || startDestination()} replace />;
  }
  return <Suspense fallback={<LoginLoadingFallback />}><Login /></Suspense>;
}

function Protected({ children }: { children: React.ReactNode }) {
  const loggedIn = typeof isLoggedIn === 'function' ? isLoggedIn() : !!getToken();
  if (!loggedIn) {
    return <Navigate to="/login" replace state={{ from: 'protected' }} />;
  }
  // First-run welcome locks the app until completed (survives refresh / URL changes)
  if (!isWelcomeCompleted()) {
    return <Navigate to="/welcome" replace />;
  }
  return <>{children}</>;
}

/** v0.7 — /download readable WITHOUT an account: APK manifest from the CDN,
 * standalone layout. Logged-in users keep the exact same Shell. */
function DownloadRoute() {
  // v0.7.1 — /download est TOUJOURS une landing standalone : ni topbar,
  // ni sidebar, ni FAB, ni Agent, connecté ou non (directive user).
  return (
    <div className="download-standalone">
      <Suspense fallback={<PageSkeleton variant="landing" />}>
        <Download />
      </Suspense>
    </div>
  );
}

/** v0.7.3 — `/` est l'ACCUEIL public : aucune redirection en navigateur
 * classique (directive user) — le tableau de bord vit sur /dashboard et la
 * connexion sur /login. Deux exceptions qui doivent continuer de fonctionner :
 * la WebView native Android (UA « Atlas-Android ») et la PWA installée
 * (display-mode standalone) ouvrent `/` comme racine d'app — elles partent
 * vers /dashboard (ou /login), sinon l'app installée serait cassée. */
function HomeRoute() {
  const loggedIn = typeof isLoggedIn === 'function' ? isLoggedIn() : !!getToken();
  const native = /Atlas-Android/i.test(navigator.userAgent || '');
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;
  if (native || standalone) {
    return <Navigate to={loggedIn ? startDestination() : '/login'} replace />;
  }
  // v0.7.7 — « / » reste la VITRINE pour tout le monde, même connecté :
  // personne n'est renvoyé vers le dashboard en demandant explicitement la
  // homepage. La page d'ouverture ne s'applique qu'après la connexion
  // (LoginGate / welcome / WebView & PWA).
  return (
    <div className="download-standalone">
      <Suspense fallback={<PageSkeleton variant="landing" />}>
        <Home />
      </Suspense>
    </div>
  );
}

/** v0.7.3 — /desktop : landing standalone de l'app bureau, comme /download. */
function DesktopRoute() {
  return (
    <div className="download-standalone">
      <Suspense fallback={<PageSkeleton variant="landing-desktop" />}>
        <DesktopPage />
      </Suspense>
    </div>
  );
}

/** /support & /supprot : landing standalone style /desktop (portail AF Marbre & Atlas). */
function SupportRoute() {
  return (
    <div className="download-standalone">
      <Suspense fallback={<PageSkeleton variant="landing-support" />}>
        <SupportPage />
      </Suspense>
    </div>
  );
}

/** /privacy, /terms, /licenses : Shell complet si connecté, PublicSettingsTopbar + FocusSidebar sinon. */
function PublicLegalOutlet() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const loggedIn = typeof isLoggedIn === 'function' ? isLoggedIn() : !!getToken();
  if (loggedIn && isWelcomeCompleted()) {
    return <Shell />;
  }
  return (
    <div className="public-legal">
      <PublicSettingsTopbar onOpenSidebar={() => setSidebarOpen(true)} />
      <div className="atlas-focus-layout">
        <FocusSidebar mobileOpen={sidebarOpen} onCloseMobile={() => setSidebarOpen(false)} />
        <main className="content content-settings-focus atlas-focus-main">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/** /about: inside shared Shell when authenticated, standalone PublicChrome when logged out. */
function AboutRoute() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const loggedIn = typeof isLoggedIn === 'function' ? isLoggedIn() : !!getToken();
  if (loggedIn && isWelcomeCompleted()) {
    return <Shell />;
  }
  return (
    <div className="public-about">
      <PublicSettingsTopbar onOpenSidebar={() => setSidebarOpen(true)} />
      <div className="atlas-focus-layout">
        <FocusSidebar mobileOpen={sidebarOpen} onCloseMobile={() => setSidebarOpen(false)} />
        <main className="content content-settings-focus atlas-focus-main">
          <Suspense fallback={<PageSkeleton variant="about" />}>
            <About />
          </Suspense>
        </main>
      </div>
    </div>
  );
}

/** /whats-new: inside shared Shell when authenticated, standalone PublicChrome when logged out. */
function WhatsNewRoute() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const loggedIn = typeof isLoggedIn === 'function' ? isLoggedIn() : !!getToken();
  if (loggedIn && isWelcomeCompleted()) {
    return <Shell />;
  }
  return (
    <div className="public-whats-new">
      <PublicSettingsTopbar onOpenSidebar={() => setSidebarOpen(true)} />
      <div className="atlas-focus-layout atlas-focus-layout--centered">
        <FocusSidebar mobileOpen={sidebarOpen} onCloseMobile={() => setSidebarOpen(false)} />
        <main className="content content-settings-focus atlas-focus-main">
          <Suspense fallback={<PageSkeleton variant="changelog" />}>
            <WhatsNew />
          </Suspense>
        </main>
      </div>
    </div>
  );
}

function WelcomeGate() {
  const isPhone = useIsPhoneShell();
  const loggedIn = typeof isLoggedIn === 'function' ? isLoggedIn() : !!getToken();
  if (!loggedIn) {
    return <Navigate to="/login" replace />;
  }
  if (isWelcomeCompleted()) {
    return <Navigate to={startDestination()} replace />;
  }
  // Phones (and the Android WebView) get the thumb-sized mobile welcome; PCs keep the full guide.
  if (isPhone) {
    return (
      <Suspense fallback={<div className="pw-stage" aria-busy="true" />}>
        <PhoneWelcome />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<div className="welcome-stage" aria-busy="true" />}>
      <Welcome />
    </Suspense>
  );
}

function skeletonVariantForPath(pathname: string): PageSkeletonVariant {
  if (pathname === '/' || pathname === '/dashboard') return 'dashboard';
  if (pathname === '/products' || pathname === '/scan') return 'products';
  if (pathname === '/receipts') return 'receipts';
  if (pathname === '/clients' || pathname === '/employees') return 'kpis3-list';
  if (
    pathname === '/bills' ||
    pathname === '/vendors' ||
    pathname === '/invoices' ||
    pathname === '/quotes' ||
    pathname === '/quick-sale'
  ) {
    return 'kpis4-list';
  }
  if (pathname === '/reimbursements') {
    return 'table-only';
  }
  if (pathname === '/balance') return 'balance';
  if (pathname === '/reports') return 'reports';
  if (pathname === '/inventory-ops') return 'inventory-ops';
  if (pathname === '/payroll') return 'payroll';
  if (pathname === '/cash-shifts') return 'cash-shifts';
  if (pathname === '/attendance') return 'attendance';
  if (pathname === '/actions') return 'actions';
  if (
    pathname.startsWith('/invoices/') ||
    pathname.startsWith('/quick-sale/') ||
    pathname.includes('/historique')
  ) {
    return 'form';
  }
  if (pathname === '/settings' || pathname.startsWith('/settings/')) return 'settings';
  if (pathname === '/about') return 'about';
  if (
    pathname === '/whats-new' ||
    pathname === '/privacy' ||
    pathname === '/terms' ||
    pathname === '/licenses'
  ) {
    return 'changelog';
  }
  return 'table-only';
}

// Show immediate feedback while a lazy page chunk loads.
function DelayedRouteSkeleton({ variant }: { variant: PageSkeletonVariant }) {
  return <PageSkeleton variant={variant} />;
}

function AtlasAgentDesktopFallback() {
  let isOpen = false;
  let width = 380;
  try {
    isOpen = sessionStorage.getItem('atlas_agent_open') === '1';
    const n = Number(localStorage.getItem('atlas_agent_width') || 380);
    if (Number.isFinite(n)) width = Math.min(800, Math.max(320, n));
  } catch {
    isOpen = false;
  }
  if (!isOpen) return null;
  return (
    <aside
      className="atlas-agent-panel open atlas-agent-skeleton-panel"
      aria-busy="true"
      aria-label="Chargement d'Atlas Agent"
      style={{ width }}
    >
      <header className="atlas-agent-head">
        <div style={{ flex: 1 }}>
          <div className="skeleton" style={{ height: 13, width: 108, marginBottom: 6 }} />
          <div className="skeleton" style={{ height: 10, width: 180 }} />
        </div>
      </header>
      <div className="atlas-agent-body">
        <AtlasAgentShimmerBody rows={2} />
      </div>
    </aside>
  );
}

/** Prefer phone shell on native APK or narrow viewports / ?mode=phone */
function useIsPhoneShell() {
  const [phone, setPhone] = useState(() => {
    if (typeof window === 'undefined') return false;
    if (isNativeApp()) return true;
    if (new URLSearchParams(window.location.search).get('mode') === 'phone') return true;
    if (new URLSearchParams(window.location.search).get('mode') === 'pc') return false;
    return window.matchMedia('(max-width: 900px)').matches;
  });
  useEffect(() => {
    if (isNativeApp()) {
      setPhone(true);
      return;
    }
    const mq = window.matchMedia('(max-width: 900px)');
    const fn = () => {
      const mode = new URLSearchParams(window.location.search).get('mode');
      if (mode === 'phone') setPhone(true);
      else if (mode === 'pc') setPhone(false);
      else setPhone(mq.matches);
    };
    if (mq.addEventListener) mq.addEventListener('change', fn);
    else mq.addListener(fn);
    return () => { if (mq.removeEventListener) mq.removeEventListener('change', fn); else mq.removeListener(fn); };
  }, []);
  return phone;
}

type ThemeMode = 'light' | 'dark' | 'system';

function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'system') {
    try {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  }
  return mode;
}

// v0.7 — remember where a theme control was clicked so the circular reveal
// grows from that exact spot. Controls are tagged [data-theme-toggle].
let themeRevealOrigin: { x: number; y: number } | null = null;
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener(
    'click',
    (e) => {
      const t = e.target as HTMLElement | null;
      if (t && typeof t.closest === 'function' && t.closest('[data-theme-toggle]')) {
        themeRevealOrigin = { x: e.clientX, y: e.clientY };
      }
    },
    true,
  );
}
function takeThemeRevealOrigin() {
  const o = themeRevealOrigin;
  themeRevealOrigin = null;
  return o;
}

function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(() => {
    const v = localStorage.getItem('atlas-theme') || 'system';
    return v === 'dark' || v === 'light' || v === 'system' ? v : 'system';
  });
  useEffect(() => {
    const sync = () => {
      const v = localStorage.getItem('atlas-theme') || 'system';
      setMode(v === 'dark' || v === 'light' || v === 'system' ? v : 'system');
    };
    window.addEventListener('atlas-theme-change', sync);
    return () => window.removeEventListener('atlas-theme-change', sync);
  }, []);

  /* Professional dialog system (global): every .modal-card gets an
     accessible close "X", and keyboard focus is trapped inside the
     topmost open overlay (Tab / Shift+Tab cycle). */
  useEffect(() => {
    const ensureClose = (card: HTMLElement) => {
      if (card.querySelector(':scope > .modal-x, .modal-x, .modal-close')) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'modal-x modal-close';
      btn.setAttribute('aria-label', 'Fermer');
      btn.innerHTML =
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
      btn.addEventListener('click', () => {
        const overlay = card.closest('.modal-overlay');
        if (overlay) overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      card.insertBefore(btn, card.firstChild);
    };
    const scan = () =>
      document.querySelectorAll<HTMLElement>('.modal-overlay .modal-card, .modal-overlay > .modal').forEach(ensureClose);
    const mo = new MutationObserver(scan);
    mo.observe(document.body, { childList: true, subtree: true });
    scan();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const overlays = document.querySelectorAll('.modal-overlay');
      const top = overlays[overlays.length - 1] as HTMLElement | undefined;
      if (!top) return;
      const f = Array.from(
        top.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null);
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      } else if (!top.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      mo.disconnect();
      document.removeEventListener('keydown', onKey, true);
    };
  }, []);
  useEffect(() => {
    const apply = () => {
      const resolved = resolveTheme(mode);
      const root = document.documentElement;
      const doApply = (colorFade = true) => {
        root.setAttribute('data-theme', resolved);
        // Legacy rules + skeletons key off .theme-dark — keep both in sync.
        root.classList.toggle('theme-dark', resolved === 'dark');
        // Native controls (select, date pickers, scrollbars) follow the theme.
        root.style.colorScheme = resolved;
        // Brief global color transition so the swap never flashes (skipped
        // when the circular reveal already animates the whole swap).
        if (colorFade) {
          root.classList.add('theme-anim');
          window.setTimeout(() => root.classList.remove('theme-anim'), 260);
        }
        // Browser / WebView chrome (status bar on phone) follows the theme.
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', resolved === 'dark' ? '#111113' : '#f4f5f7');
      };
      // v0.7 — theme swap: a circular reveal that grows from the exact spot
      // of the switch the user clicked (light→dark AND dark→light), via the
      // View Transitions API; graceful cross-fade fallback where it is missing.
      const prev = root.getAttribute('data-theme');
      const reduce = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (prev && prev !== resolved && !reduce) {
        const doc = document as Document & { startViewTransition?: (cb: () => void) => any };
        if (typeof doc.startViewTransition === 'function') {
          const o = takeThemeRevealOrigin();
          const x = o ? o.x : window.innerWidth - 44;
          const y = o ? o.y : 44;
          const vt = doc.startViewTransition(() => doApply(false));
          const ready = vt ? vt.ready : null;
          if (ready && typeof ready.then === 'function') {
            ready.then(() => {
              const radius = Math.hypot(
                Math.max(x, window.innerWidth - x),
                Math.max(y, window.innerHeight - y),
              );
              doc.documentElement.animate(
                {
                  clipPath: [
                    `circle(0px at ${x}px ${y}px)`,
                    `circle(${radius}px at ${x}px ${y}px)`,
                  ],
                },
                {
                  duration: 480,
                  easing: 'cubic-bezier(0.35, 0, 0.25, 1)',
                  pseudoElement: '::view-transition-new(root)',
                },
              );
            }).catch(() => { /* transition skipped (interrupted) — fine */ });
          }
          return;
        }
        root.classList.add('theme-anim');
        doApply();
        window.setTimeout(() => root.classList.remove('theme-anim'), 420);
        return;
      }
      doApply(!reduce && !!prev && prev !== resolved);
    };
    apply();
    localStorage.setItem('atlas-theme', mode);
    if (mode !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const fn = () => apply();
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, [mode]);
  return {
    mode,
    resolved: resolveTheme(mode),
    setMode,
    toggle: () => setMode((m) => (resolveTheme(m) === 'dark' ? 'light' : 'dark')),
  };
}

function SettingsSurfaceOrPage({ isSettings, children }: { isSettings: boolean; children: React.ReactNode }) {
  return isSettings ? <SettingsSurface>{children}</SettingsSurface> : <>{children}</>;
}

/** Full PC desk — all ERP modules + action inbox */
function DesktopShell() {
  const navigate = useNavigate();
  const location = useLocation();
  useProfileWarm();
  // v0.7 — topbar/avatar re-render as soon as the profile cache warms.
  useProfileTick();
  const isFocusRoute =
    location.pathname === '/settings' ||
    location.pathname.startsWith('/settings/') ||
    location.pathname === '/about' ||
    location.pathname === '/whats-new' ||
    location.pathname === '/privacy' ||
    location.pathname === '/terms' ||
    location.pathname === '/licenses';
  // Detail pages (no list of their own in the sidebar) get a back pill instead
  // of the « Tableau de bord » pill, which only lives on the focus pages.
  const detailBack = detailBackTarget(location.pathname);
  const [focusSidebarOpen, setFocusSidebarOpen] = useState(false);
  const [shellAlerts, setShellAlerts] = useState<any[]>([]);
  const [shellUserOpen, setShellUserOpen] = useState(false);

  const [shellNotifOpen, setShellNotifOpen] = useState(false);

  // v0.7.7 — la topbar Paramètres rétrécit en descendant, grandit en remontant
  const [settingsBarCompact, setSettingsBarCompact] = useState(false);
  const compactRef = useRef(false);
  const dockExpansionUntil = useRef(0);
  const desktopDockTitleRef = useRef<HTMLButtonElement>(null);
  const dockRef = useRef<HTMLElement>(null);
  const dockHovered = useRef(false);
  const dockHoverExpanded = useRef(false);

  const [actionsCompact, setActionsCompact] = useState(false);
  const actionsCompactRef = useRef(false);
  const actionsExpansionUntil = useRef(0);
  const actionsHovered = useRef(false);
  const actionsHoverExpanded = useRef(false);
  const actionsPinnedRef = useRef(false);
  const actionsMouseFocusRef = useRef(false);
  const actionsSlotRef = useRef<HTMLDivElement>(null);

  const hasActionsKeyboardFocus = () => {
    const slot = actionsSlotRef.current;
    const active = document.activeElement as HTMLElement | null;
    if (!slot || !active || !slot.contains(active)) return false;
    if (actionsMouseFocusRef.current) return false;
    return true;
  };

  const hasActionsOpenPopover = () => {
    const slot = actionsSlotRef.current;
    if (!slot) return false;
    return !!slot.querySelector('[aria-expanded="true"]');
  };

  const collapseActionsIfEligible = () => {
    if (actionsPinnedRef.current || actionsHovered.current || Date.now() < actionsExpansionUntil.current) return;
    if (hasActionsOpenPopover()) return;
    const slot = actionsSlotRef.current;
    const active = document.activeElement as HTMLElement | null;
    if (slot && active && slot.contains(active) && actionsMouseFocusRef.current) {
      active.blur?.();
    }
    if (hasActionsKeyboardFocus()) return;
    if (actionsHoverExpanded.current || compactRef.current || window.scrollY > 140) {
      actionsHoverExpanded.current = false;
      actionsCompactRef.current = true;
      setActionsCompact(true);
    }
  };

  useEffect(() => {
    // Start each page expanded; retain hysteresis once the user scrolls.
    setSettingsBarCompact(false);
    compactRef.current = false;
    dockHovered.current = false;
    dockHoverExpanded.current = false;
    dockExpansionUntil.current = 0;

    setActionsCompact(false);
    actionsCompactRef.current = false;
    actionsHovered.current = false;
    actionsHoverExpanded.current = false;
    actionsPinnedRef.current = false;
    actionsMouseFocusRef.current = false;
    actionsExpansionUntil.current = 0;

    let last = window.scrollY;
    let dockAcc = 0;
    let actionsAcc = 0;
    const onScroll = () => {
      const y = window.scrollY;
      const d = y - last;
      last = y;
      if (y <= 60) {
        dockAcc = 0;
        actionsAcc = 0;
        actionsPinnedRef.current = false;
        if (compactRef.current) { compactRef.current = false; dockHoverExpanded.current = false; setSettingsBarCompact(false); }
        if (actionsCompactRef.current) { actionsCompactRef.current = false; actionsHoverExpanded.current = false; setActionsCompact(false); }
        return;
      }
      const dockLocked = dockHovered.current || Date.now() < dockExpansionUntil.current || !!document.querySelector('.ac-desktop-dock .ac-topbar-user-btn[aria-expanded="true"], .ac-desktop-dock .ac-topbar-bell[aria-expanded="true"]');
      const actionsLocked = actionsHovered.current || Date.now() < actionsExpansionUntil.current || hasActionsKeyboardFocus() || hasActionsOpenPopover();

      if (d > 0) {
        if (dockLocked) dockAcc = 0;
        else {
          dockAcc = dockAcc > 0 ? dockAcc + d : d;
          if (!compactRef.current && y > 140 && dockAcc > 48) {
            if (document.activeElement?.closest('.ac-desktop-dock .ac-topbar-right')) desktopDockTitleRef.current?.focus();
            dockHoverExpanded.current = false;
            compactRef.current = true; setSettingsBarCompact(true);
          }
        }
        if (actionsLocked) actionsAcc = 0;
        else {
          actionsAcc = actionsAcc > 0 ? actionsAcc + d : d;
          if (!actionsCompactRef.current && y > 140 && actionsAcc > 48) {
            actionsPinnedRef.current = false;
            actionsHoverExpanded.current = false;
            actionsCompactRef.current = true; setActionsCompact(true);
          }
        }
      } else if (d < 0) {
        dockAcc = dockAcc < 0 ? dockAcc + d : d;
        actionsAcc = actionsAcc < 0 ? actionsAcc + d : d;
        if (compactRef.current && dockAcc < -48) { compactRef.current = false; dockHoverExpanded.current = false; setSettingsBarCompact(false); }
        if (actionsCompactRef.current && actionsAcc < -48) { actionsCompactRef.current = false; actionsHoverExpanded.current = false; actionsPinnedRef.current = false; setActionsCompact(false); }
      }
    };

    const onDocPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      const target = event.target instanceof Node ? event.target : null;
      if (actionsHovered.current && actionsSlotRef.current && target && !actionsSlotRef.current.contains(target)) {
        actionsHovered.current = false;
        collapseActionsIfEligible();
      }
      if (dockHovered.current && dockRef.current && target && !dockRef.current.contains(target)) {
        dockHovered.current = false;
        if ((dockHoverExpanded.current || window.scrollY > 140) && Date.now() >= dockExpansionUntil.current && !document.querySelector('.ac-desktop-dock .ac-topbar-user-btn[aria-expanded="true"], .ac-desktop-dock .ac-topbar-bell[aria-expanded="true"]')) {
          dockHoverExpanded.current = false;
          compactRef.current = true;
          setSettingsBarCompact(true);
        }
      }
    };

    const onDocKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') actionsMouseFocusRef.current = false;
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('pointermove', onDocPointerMove, { passive: true });
    document.addEventListener('keydown', onDocKeyDown, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('pointermove', onDocPointerMove);
      document.removeEventListener('keydown', onDocKeyDown);
    };
  }, [location.pathname]);

  useEffect(() => {
    if (!shellNotifOpen && !shellUserOpen && !dockHovered.current && (dockHoverExpanded.current || (window.scrollY > 140 && Date.now() >= dockExpansionUntil.current && compactRef.current))) {
      dockHoverExpanded.current = false;
      compactRef.current = true;
      setSettingsBarCompact(true);
    }
  }, [shellNotifOpen, shellUserOpen]);

  const expandDesktopDock = () => {
    dockHoverExpanded.current = false;
    compactRef.current = false;
    dockExpansionUntil.current = Date.now() + 400;
    setSettingsBarCompact(false);
  };

  /* v0.9.3 — the dock grows smoothly when it expands (tap on the title or hover).
     Width is `fit-content !important` (animations can't override it), so the
     reveal is a clip-path sweep from the previous width plus a fade-in of the
     right-hand controls (CSS). */
  const dockIsCompact = settingsBarCompact && !shellNotifOpen && !shellUserOpen;
  const dockWidthRef = useRef(0);
  const dockAnimRef = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    const prev = dockWidthRef.current;
    dockAnimRef.current?.cancel();
    const next = el.offsetWidth;
    dockWidthRef.current = next;
    if (dockIsCompact || !prev || next - prev < 4 || typeof el.animate !== 'function') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const inset = Math.max(0, (next - prev) / 2);
    const anim = el.animate(
      [
        { clipPath: `inset(-24px ${inset}px -24px ${inset}px round 999px)` },
        { clipPath: 'inset(-24px 0px -24px 0px round 999px)' },
      ],
      { duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    dockAnimRef.current = anim;
    const done = () => {
      if (dockAnimRef.current === anim) dockAnimRef.current = null;
    };
    anim.onfinish = done;
    anim.oncancel = done;
  }, [dockIsCompact]);
  useEffect(() => {
    const el = dockRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      if (!dockAnimRef.current) dockWidthRef.current = el.offsetWidth;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);


  useEffect(() => {
    setFocusSidebarOpen(false);
    setShellUserOpen(false);
  }, [location.pathname, location.search]);

  const { mode: themeMode } = useTheme();
  const [badges, setBadges] = useState<NavBadges>(EMPTY_BADGES);
  /** Same count the notifications popover header shows ("N alertes"): badge kinds + extra shell alerts (cheques…). */
  const shellNotifTotal = (() => {
    const covered = new Set<string>();
    if (badges.actions_pending > 0) covered.add('mobile_actions');
    if (badges.products_low > 0) covered.add('low_stock');
    if (badges.invoices_unpaid > 0) covered.add('unpaid_invoices');
    if (badges.employees_pay_due > 0) covered.add('pay_due');
    const extra = shellAlerts.filter((a: any) => !covered.has(String(a?.kind || '').toLowerCase())).slice(0, 6).length;
    return badges.actions_pending + badges.employees_pay_due + badges.invoices_unpaid + badges.products_low + extra;
  })();
  // Extra shell alerts (cheques due…) feed both the bell badge and the popover, so the
  // badge number always equals the popover's "N alertes" pill. Refreshed with the nav
  // badges (same 15s-throttled cadence) and again whenever the popover opens.
  useEffect(() => {
    let cancelled = false;
    api.getAlerts().then((r: any) => { if (!cancelled) setShellAlerts(r?.data || []); }).catch(() => { /* keep last */ });
    return () => { cancelled = true; };
  }, [shellNotifOpen, badges]);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const primaryRailRef = useRef<HTMLElement>(null);
  // The desktop rail stays compact; the existing phone drawer keeps its labels.
  const sidebarCollapsed = !mobileNavOpen;
  const shellOverlayOpen = shellNotifOpen || mobileNavOpen;
  useEffect(() => {
    document.documentElement.classList.toggle('atlas-overlay-open', shellOverlayOpen);
    return () => document.documentElement.classList.remove('atlas-overlay-open');
  }, [shellOverlayOpen]);
  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.documentElement.classList.add('mobile-nav-open');
    return () => {
      document.removeEventListener('keydown', onKey);
      document.documentElement.classList.remove('mobile-nav-open');
    };
  }, [mobileNavOpen]);
  // Close drawer on route change
  const locPath = useLocation().pathname;
  useEffect(() => {
    setMobileNavOpen(false);
  }, [locPath]);

  useEffect(() => {
    const run = () => {
      for (const load of Object.values(PAGE_PREFETCHERS)) void load().catch(() => {});
    };
    let cancelled = false;
    const prefetch = () => { if (!cancelled) run(); };
    if ('requestIdleCallback' in window) {
      const id = window.requestIdleCallback(prefetch, { timeout: 2500 });
      return () => { cancelled = true; window.cancelIdleCallback(id); };
    }
    const id = setTimeout(prefetch, 1200);
    return () => { cancelled = true; clearTimeout(id); };
  }, []);

  // Warm the next page chunk and its main read on hover, focus or touch.
  useEffect(() => {
    const onIntent = (event: Event) => {
      const target = event.target as Element | null;
      const link = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link) return;
      try {
        const url = new URL(link.getAttribute('href') || '', window.location.origin);
        if (url.origin !== window.location.origin) return;
        prefetchPage(url.pathname);
      } catch { /* ignore malformed href */ }
    };
    document.addEventListener('pointerover', onIntent, { passive: true });
    document.addEventListener('focusin', onIntent);
    document.addEventListener('touchstart', onIntent, { passive: true });
    return () => {
      document.removeEventListener('pointerover', onIntent);
      document.removeEventListener('focusin', onIntent);
      document.removeEventListener('touchstart', onIntent);
    };
  }, []);

  // Nav notification counts (unpaid, low stock, pending actions…)
  useEffect(() => {
    let cancelled = false;
    let lastLoadAt = 0;
    let loading = false;
    const load = (force = false) => {
      const now = Date.now();
      if (loading || (!force && now - lastLoadAt < 15_000)) return;
      loading = true;
      lastLoadAt = now;
      api
        .getNavBadges()
        .then((r: any) => {
          if (!cancelled && r?.data) setBadges({ ...EMPTY_BADGES, ...r.data });
        })
        .catch(() => { /* keep last */ })
        .finally(() => { loading = false; });
    };
    load(true);
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 120_000);
    const onFocus = () => load();
    const onRefresh = () => load(true);
    const onVisibility = () => { if (document.visibilityState === 'visible') load(); };
    window.addEventListener('focus', onFocus);
    window.addEventListener('atlas-nav-badges-refresh', onRefresh as EventListener);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(t);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('atlas-nav-badges-refresh', onRefresh as EventListener);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const logout = () => {
    // v0.7.5 — prévient le serveur (appareil « reprenable » 30 j) avant de vider
    void (async () => {
      try {
        if (!getDesktopBridge()) {
          await Promise.race([api.selfLogout(), new Promise((r) => setTimeout(r, 1500))]);
        }
      } catch { /* */ }
      await logoutSession();
      invalidateAvatarCache();
      // Full navigation so protected Shell cannot flash dashboard without session
      window.location.replace('/login');
    })();
  };

  return (
    <>
      <ScrollToTop />
      <AtlasLoadingBar />
      <DesktopFirstRunSetup />
      <div className={`layout${sidebarCollapsed ? ' sidebar-collapsed' : ''}${mobileNavOpen ? ' mobile-nav-open' : ''}${isFocusRoute ? ' layout--focus' : ''}`}>
      <OfflineBanner />

      {(
      <>
      <button
        type="button"
        className="mobile-nav-toggle"
        aria-label={mobileNavOpen ? 'Fermer le menu' : 'Ouvrir le menu'}
        aria-expanded={mobileNavOpen}
        onClick={() => setMobileNavOpen((v) => !v)}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          {mobileNavOpen ? (
            <>
              <path d="M18 6L6 18" />
              <path d="M6 6l12 12" />
            </>
          ) : (
            <>
              <path d="M4 7h16" />
              <path d="M4 12h16" />
              <path d="M4 17h16" />
            </>
          )}
        </svg>
      </button>
      {mobileNavOpen && (
        <button
          type="button"
          className="mobile-nav-backdrop"
          aria-label="Fermer le menu"
          onClick={() => setMobileNavOpen(false)}
        />
      )}
      
      {/* v0.7 — dock mobile (téléphone / tablette portrait) : barre basse
          translucide, libellés opaques, bouton central surélevé */}
      <nav className="mobile-dock" aria-label="Navigation principale mobile">
        <NavLink to="/dashboard" end className={({ isActive }) => `mobile-dock-item${isActive ? ' active' : ''}`}>
          <NavIcon d="M4 10.5L12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1v-9.5z" />
          <span>Accueil</span>
        </NavLink>
        <NavLink to="/products" className={({ isActive }) => `mobile-dock-item${isActive ? ' active' : ''}`}>
          <NavIcon d="M21 8l-9-5-9 5v8l9 5 9-5V8zM3 8l9 5 9-5M12 13v8" />
          <span>Produits</span>
        </NavLink>
        {canManageStock() && (
          <NavLink to="/scan" className={({ isActive }) => `mobile-dock-item mobile-dock-center${isActive ? ' active' : ''}`}>
            <span className="dock-bubble">
              <NavIcon d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 12h8" />
            </span>
            <span>Scan</span>
          </NavLink>
        )}
        {canSell() && (
          <NavLink to="/quick-sale" className={({ isActive }) => `mobile-dock-item${isActive ? ' active' : ''}`}>
            <NavIcon d="M6 2h12l1 5H5l1-5zM5 7v13a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V7M9 11h6" />
            <span>Vente</span>
          </NavLink>
        )}
        <NavLink to="/settings" className={({ isActive }) => `mobile-dock-item${isActive ? ' active' : ''}`}>
          <NavIcon d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM19.4 12a7.4 7.4 0 0 0-.12-1.3l2.1-1.6-2-3.5-2.45 1a7.4 7.4 0 0 0-2.2-1.3L14.3 2.6h-4l-.43 2.7a7.4 7.4 0 0 0-2.2 1.3l-2.45-1-2 3.5 2.1 1.6a7.4 7.4 0 0 0 0 2.6l-2.1 1.6 2 3.5 2.45-1a7.4 7.4 0 0 0 2.2 1.3l.43 2.7h4l.43-2.7a7.4 7.4 0 0 0 2.2-1.3l2.45 1 2-3.5-2.1-1.6c.08-.43.12-.86.12-1.3z" />
          <span>Réglages</span>
        </NavLink>
      </nav>

      <aside
        ref={primaryRailRef}
        className={`sidebar ac-sidebar${sidebarCollapsed ? ' is-collapsed' : ''}${mobileNavOpen ? ' mobile-open' : ''}`}
        aria-expanded={!sidebarCollapsed || mobileNavOpen}
        onClick={(e) => {
          const a = (e.target as HTMLElement).closest('a');
          if (a) setMobileNavOpen(false);
        }}
      >
        <div className="logo atlas-brand-host">
          {/* L — inline SVG sunburst lockup; "Atlas" retracts into the mark when the rail collapses. */}
          <SidebarQuickActions
            isCollapsed={sidebarCollapsed && !mobileNavOpen}
            subtitle={isStockRole() ? 'Stock · magasinier' : 'Stock & facturation'}
            canCreateInvoice={canOfficeWork() || canSell()}
            canCreateProduct={canManageStock()}
            onCloseMobile={() => setMobileNavOpen(false)}
          />
        </div>
                <nav>
          <div className="nav-section">Vue d&apos;ensemble</div>
          {canOfficeWork() && (
          <NavLink to="/dashboard" end className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Tableau de bord" aria-label="Tableau de bord">
            <span className="nav-main"><NavIcon d="M4 10.5L12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1v-9.5z" /><span className="nav-label">Tableau de bord</span></span>
          </NavLink>
          )}
          <div className="nav-section">Catalogue</div>
{canManageStock() && (
          <NavLink to="/products" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Produits & stock" aria-label="Produits & stock">
            <span className="nav-main"><NavIcon d="M21 8l-9-5-9 5v8l9 5 9-5V8zM3 8l9 5 9-5M12 13v8" /><span className="nav-label">Produits &amp; stock</span></span>
          </NavLink>
          )}
          {canOfficeWork() && (
          <>
          <div className="nav-section">Relation client</div>
          <NavLink to="/clients" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Clients" aria-label="Clients">
            <span className="nav-main"><NavIcon paths={['M17 18a2 2 0 0 0-2-2H9a2 2 0 0 0-2 2', 'M12 14a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M16 2v4', 'M14 4h4']} /><span className="nav-label">Clients</span></span>
          </NavLink>
          <div className="nav-section">Équipe</div>
          <NavLink to="/employees" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Employés" aria-label="Employés">
            <span className="nav-main"><NavIcon paths={['M16 20V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v15', 'M2 10h20v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-8z', 'M6 10V8a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2']} /><span className="nav-label">Employés</span></span>
          </NavLink>
          
          <NavLink to="/attendance" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Présence" aria-label="Présence">
            <span className="nav-main"><NavIcon d="M12 6v6l4 2M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z"/><span className="nav-label">Présence</span></span>
          </NavLink>
<NavLink to="/quotes" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Devis" aria-label="Devis">
            <span className="nav-main"><NavIcon d="M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM8 11h8M8 15h6" /><span className="nav-label">Devis</span></span>
          </NavLink>
          <NavLink to="/quick-sale" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Vente rapide" aria-label="Vente rapide">
            <span className="nav-main"><NavIcon d="M3 4h2l2.2 10.2a2 2 0 0 0 2 1.6h7.6a2 2 0 0 0 2-1.6L20 7H7M9 19a1.5 1.5 0 1 0 0.01 0M17 19a1.5 1.5 0 1 0 0.01 0" /><span className="nav-label">Vente rapide</span></span></NavLink>
          <NavLink to="/invoices" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Factures de vente" aria-label="Factures de vente">
            <span className="nav-main"><NavIcon d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h8" /><span className="nav-label">Factures de vente</span></span>
          </NavLink>
          <NavLink to="/reimbursements" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Remboursements" aria-label="Remboursements">
            <span className="nav-main"><NavIcon d="M3 12a9 9 0 1 0 9-9M3 4v5h5M12 8v4l3 2" /><span className="nav-label">Remboursements</span></span>
          </NavLink>
          <NavLink to="/receipts" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Reçus" aria-label="Reçus">
            <span className="nav-main"><NavIcon d="M6 3h12v18l-2-1.5L14 21l-2-1.5L10 21l-2-1.5L6 21V3zM9 8h6M9 12h6" /><span className="nav-label">Reçus</span></span>
          </NavLink>
          </>
          )}
          {canOfficeWork() && (
          <>
          <div className="nav-section">Achats</div>
          <NavLink to="/vendors" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Fournisseurs" aria-label="Fournisseurs">
            <span className="nav-main"><NavIcon d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6" /><span className="nav-label">Fournisseurs</span></span>
          </NavLink>
          <NavLink to="/bills" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Factures d'achat" aria-label="Factures d'achat">
            <span className="nav-main"><NavIcon d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M12 18v-6M9 15h6" /><span className="nav-label">Factures d&apos;achat</span></span>
            <NavCount n={Math.max(badges.bills_unpaid, badges.bills_receive)} tone="warn" />
          </NavLink>
          </>
          )}
          {canOfficeWork() && (
          <>
          <div className="nav-section">Finance</div>
          <NavLink to="/balance" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Solde & recettes" aria-label="Solde & recettes">
            <span className="nav-main"><NavIcon d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /><span className="nav-label">Solde &amp; recettes</span></span>
          </NavLink>
          <NavLink to="/cash-shifts" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Clôtures de caisse" aria-label="Clôtures de caisse">
            <span className="nav-main"><NavIcon paths={['M3 10h18v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9z', 'M6 10V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v5', 'M7 15h4', 'M15 15h2']} /><span className="nav-label">Clôtures de caisse</span></span>
          </NavLink>
          {canManagePayroll() && (
          <NavLink to="/payroll" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Paie CNSS / AMO" aria-label="Paie CNSS / AMO">
            <span className="nav-main"><NavIcon paths={['M2 6h20v12H2z', 'M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z', 'M6 12h.01', 'M18 12h.01']} /><span className="nav-label">Paie CNSS / AMO</span></span>
          </NavLink>
          )}
          <NavLink to="/reports" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Rapports & clôture" aria-label="Rapports & clôture">
            <span className="nav-main"><NavIcon d="M3 3v18h18M7 14l4-4 3 3 5-6" /><span className="nav-label">Rapports &amp; clôture</span></span>
          </NavLink>
          </>
          )}
          {canAccessInventoryOps() && (
          <NavLink to="/inventory-ops" className={({ isActive }) => (isActive ? 'active' : '')} data-tooltip="Ops stock" aria-label="Ops stock">
            <span className="nav-main"><NavIcon paths={['M8 3L4 7l4 4', 'M4 7h16', 'M16 21l4-4-4-4', 'M20 17H4']} /><span className="nav-label">Ops stock</span></span>
          </NavLink>
          )}
        </nav>
        <nav className="sidebar-settings-nav" aria-label="Paramètres">
          <NavLink to="/settings" state={focusOverlayState(location)} aria-label="Paramètres" data-tooltip="Paramètres" className={({ isActive }) => (isActive ? 'active' : '')}>
            <span className="nav-main"><NavIcon d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM19.4 12a7.4 7.4 0 0 0-.12-1.3l2.1-1.6-2-3.5-2.45 1a7.4 7.4 0 0 0-2.2-1.3L14.3 2.6h-4l-.43 2.7a7.4 7.4 0 0 0-2.2 1.3l-2.45-1-2 3.5 2.1 1.6a7.4 7.4 0 0 0 0 2.6l-2.1 1.6 2 3.5 2.45-1a7.4 7.4 0 0 0 2.2 1.3l.43 2.7h4l.43-2.7a7.4 7.4 0 0 0 2.2-1.3l2.45 1 2-3.5-2.1-1.6c.08-.43.12-.86.12-1.3z" /><span className="nav-label">Paramètres</span></span>
          </NavLink>
        </nav>
        {/* collapse: double-clic logo or bouton topbar */}
      </aside>
      <RailTooltip rail={primaryRailRef} />

        {sidebarCollapsed && (
          <div className="atlas-collapsed-alerts" aria-label="Alertes">
{badges.invoices_unpaid > 0 && (
              <NavLink to="/invoices" className="atlas-collapsed-alert tone-danger">
                <span className="aca-dot" />
                <span>Factures impayées</span>
                <span className="aca-count">{badges.invoices_unpaid}</span>
              </NavLink>
            )}
            {badges.products_low > 0 && (
              <NavLink to="/products" className="atlas-collapsed-alert tone-danger">
                <span className="aca-dot" />
                <span>Stock bas</span>
                <span className="aca-count">{badges.products_low}</span>
              </NavLink>
            )}
            {badges.actions_pending > 0 && (
              <NavLink to="/actions" className="atlas-collapsed-alert tone-warn">
                <span className="aca-dot" />
                <span>Actions mobile</span>
                <span className="aca-count">{badges.actions_pending}</span>
              </NavLink>
            )}
            {badges.vr_open > 0 && (
              <NavLink to="/quick-sale" className="atlas-collapsed-alert tone-warn">
                <span className="aca-dot" />
                <span>VR ouvertes</span>
                <span className="aca-count">{badges.vr_open}</span>
              </NavLink>
            )}
          </div>
        )}
      </>
      )}

        <div className="ac-main-column">
        <div className="ac-desktop-top-row">
        {!isFocusRoute && detailBack && (
          <Link
            className={`ac-home-pill ac-back-pill${actionsCompact ? '' : ' is-expanded'}`}
            to={detailBack.to}
            aria-label={`Retour : ${detailBack.label}`}
            title={`Retour : ${detailBack.label}`}
            onClick={(event) => {
              // Came from inside the app → real « back » (keeps filters / scroll); else open the list.
              const idx = (window.history.state as { idx?: number } | null)?.idx;
              if (typeof idx === 'number' && idx > 0) {
                event.preventDefault();
                navigate(-1);
              }
            }}
          >
            <ArrowLeft size={16} strokeWidth={2} aria-hidden="true" />
            <span className="ac-home-pill-label">{detailBack.label}</span>
          </Link>
        )}
        <div
          ref={actionsSlotRef}
          id="desktop-catalog-actions"
          className={`desktop-catalog-actions-slot${actionsCompact ? ' desktop-catalog-actions-slot--compact' : ''}`}
          data-compact={actionsCompact ? 'true' : 'false'}
          onPointerDown={(event) => {
            actionsMouseFocusRef.current = event.pointerType === 'mouse';
          }}
          onPointerEnter={(event) => {
            // Hovering keeps the bar compact: only the button under the pointer
            // widens to show its label (CSS), so the cursor never has to chase it.
            if (event.pointerType === 'mouse') actionsHovered.current = true;
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse') {
              // React reports `window` as relatedTarget when the pointer leaves the
              // browser window — `contains(window)` would throw (not a Node).
              const related = event.relatedTarget;
              if (related instanceof Node && event.currentTarget.contains(related)) return;
              actionsHovered.current = false;
              collapseActionsIfEligible();
            }
          }}
          onBlur={(event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && event.currentTarget.contains(next)) return;
            actionsMouseFocusRef.current = false;
            if ((actionsHoverExpanded.current || compactRef.current || window.scrollY > 140) && !actionsPinnedRef.current && !actionsHovered.current && Date.now() >= actionsExpansionUntil.current && !hasActionsOpenPopover()) {
              actionsHoverExpanded.current = false;
              actionsCompactRef.current = true;
              setActionsCompact(true);
            }
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget && (actionsHoverExpanded.current || actionsCompactRef.current)) {
              actionsPinnedRef.current = true;
              actionsHoverExpanded.current = false;
              actionsCompactRef.current = false;
              actionsExpansionUntil.current = Date.now() + 400;
              setActionsCompact(false);
            }
          }}
        />
        <header ref={dockRef} className={`ac-topbar ac-topbar--bionis ac-desktop-dock${settingsBarCompact && !shellNotifOpen && !shellUserOpen ? ' ac-topbar--compact' : ''}`} role="banner"
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') {
              dockHovered.current = true;
              if (compactRef.current) {
                dockHoverExpanded.current = true;
                compactRef.current = false;
                setSettingsBarCompact(false);
              }
            }
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse') {
              // React reports `window` as relatedTarget when the pointer leaves the
              // browser window — `contains(window)` would throw (not a Node).
              const related = event.relatedTarget;
              if (related instanceof Node && event.currentTarget.contains(related)) return;
              dockHovered.current = false;
              if ((dockHoverExpanded.current || window.scrollY > 140) && !shellNotifOpen && !shellUserOpen && Date.now() >= dockExpansionUntil.current) {
                dockHoverExpanded.current = false;
                compactRef.current = true;
                setSettingsBarCompact(true);
              }
            }
          }}>
          <div className="ac-topbar-left">
            {!settingsBarCompact && !isFocusRoute && <button
              type="button"
              className="ac-topbar-icon ac-topbar-menu-btn secondary ac-topbar-menu-mobile"
              aria-label={mobileNavOpen ? 'Fermer le menu' : 'Ouvrir le menu'}
              onClick={() => {
                setMobileNavOpen((v) => {
                  const next = !v;
                  return next;
                });
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                <path d="M4 7h16M4 12h16M4 17h16" strokeLinecap="round" />
              </svg>
            </button>}
            <button ref={desktopDockTitleRef} type="button" className="ac-topbar-title ac-dock-expand" aria-label="Barre de commandes" aria-expanded={!settingsBarCompact} onClick={expandDesktopDock}>
              {titleForPath(location.pathname).replace(/ · Atlas$/, '')}
            </button>
          </div>
          {/* Always mounted: the user menu owns the Langue / logout dialogs, so unmounting
              this block when the dock compacts on scroll closed them on their own. */}
          <div className="ac-topbar-right" hidden={settingsBarCompact && !shellNotifOpen && !shellUserOpen}>
            <button
              type="button"
              className="ac-topbar-icon secondary ac-dock-search"
              aria-label="Recherche globale"
              title="Rechercher (Ctrl+K)"
              onClick={() => window.dispatchEvent(new Event('atlas-search-open'))}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" aria-hidden>
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" strokeLinecap="round" />
              </svg>
            </button>
            <button
              type="button"
              data-theme-toggle
              className="ac-topbar-icon secondary ac-topbar-theme"
              aria-label={resolveTheme(themeMode) === 'dark' ? 'Passer en thème clair' : 'Passer en thème sombre'}
              title={resolveTheme(themeMode) === 'dark' ? 'Thème clair' : 'Thème sombre'}
              onClick={() => setTheme(resolveTheme(themeMode) === 'dark' ? 'light' : 'dark')}
            >
              {resolveTheme(themeMode) === 'dark' ? (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" aria-hidden>
                  <circle cx="12" cy="12" r="4.2" />
                  <path d="M12 2.5v2.2M12 19.3v2.2M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6" strokeLinecap="round" />
                </svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" aria-hidden>
                  <path d="M21 14.5A8.5 8.5 0 1 1 9.5 3 7 7 0 0 0 21 14.5z" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
            <div className="ac-topbar-notif-wrap">
              <button
                type="button"
                className="ac-topbar-icon secondary ac-topbar-bell"
                aria-label="Notifications"
                aria-expanded={shellNotifOpen}
                onClick={() => { setShellNotifOpen((v) => !v); setShellUserOpen(false); }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" aria-hidden>
                  <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                </svg>
                {shellNotifTotal > 0 ? (
                  <span className="ac-topbar-badge">
                    {Math.min(99, shellNotifTotal)}
                  </span>
                ) : null}
              </button>
              {shellNotifOpen && (() => {
                const totalBadgeAlerts = badges.actions_pending + badges.employees_pay_due + badges.invoices_unpaid + badges.products_low;
                const coveredKinds = new Set<string>();
                if (badges.actions_pending > 0) coveredKinds.add('mobile_actions');
                if (badges.products_low > 0) coveredKinds.add('low_stock');
                if (badges.invoices_unpaid > 0) coveredKinds.add('unpaid_invoices');
                if (badges.employees_pay_due > 0) coveredKinds.add('pay_due');
                const extraAlerts = shellAlerts.filter((a: any) => !coveredKinds.has(String(a?.kind || '').toLowerCase())).slice(0, 6);
                const visibleCount = totalBadgeAlerts + extraAlerts.length;
                return (
                <>
                  <div className="ac-topbar-menu-backdrop" role="presentation" aria-hidden onClick={() => setShellNotifOpen(false)} />
                  <div className="ac-notif-panel" role="dialog" aria-label="Notifications">
                    <div className="ac-notif-head">
                      <div className="ac-notif-head-title">
                        <strong>Notifications</strong>
                        <span className={`ac-notif-count-pill${visibleCount > 0 ? ' is-active' : ''}`}>
                          {visibleCount > 0 ? `${visibleCount} alerte${visibleCount > 1 ? 's' : ''}` : 'À jour'}
                        </span>
                      </div>
                    </div>
                    <ul className="ac-notif-list">
                      {badges.actions_pending > 0 && (
                        <li>
                          <button type="button" className="ac-notif-item" onClick={() => { setShellNotifOpen(false); navigate('/actions'); }}>
                            <span className="ac-notif-ico is-warn"><ClipboardCheck size={15} aria-hidden /></span>
                            <span className="ac-notif-copy">
                              <strong>Actions mobile</strong>
                              <em>{badges.actions_pending} demande{badges.actions_pending > 1 ? 's' : ''} en attente</em>
                            </span>
                            <ChevronRight size={14} className="ac-notif-chev" aria-hidden />
                          </button>
                        </li>
                      )}
                      {badges.products_low > 0 && (
                        <li>
                          <button type="button" className="ac-notif-item" onClick={() => { setShellNotifOpen(false); navigate('/products'); }}>
                            <span className="ac-notif-ico is-danger"><Package size={15} aria-hidden /></span>
                            <span className="ac-notif-copy">
                              <strong>Stock bas</strong>
                              <em>{badges.products_low} article{badges.products_low > 1 ? 's' : ''} sous le seuil</em>
                            </span>
                            <ChevronRight size={14} className="ac-notif-chev" aria-hidden />
                          </button>
                        </li>
                      )}
                      {badges.invoices_unpaid > 0 && (
                        <li>
                          <button type="button" className="ac-notif-item" onClick={() => { setShellNotifOpen(false); navigate('/invoices'); }}>
                            <span className="ac-notif-ico is-danger"><FileText size={15} aria-hidden /></span>
                            <span className="ac-notif-copy">
                              <strong>Factures impayées</strong>
                              <em>{badges.invoices_unpaid} facture{badges.invoices_unpaid > 1 ? 's' : ''} à encaisser</em>
                            </span>
                            <ChevronRight size={14} className="ac-notif-chev" aria-hidden />
                          </button>
                        </li>
                      )}
                      {badges.employees_pay_due > 0 && (
                        <li>
                          <button type="button" className="ac-notif-item" onClick={() => { setShellNotifOpen(false); navigate('/employees'); }}>
                            <span className="ac-notif-ico is-warn"><Users size={15} aria-hidden /></span>
                            <span className="ac-notif-copy">
                              <strong>Paies dues</strong>
                              <em>{badges.employees_pay_due} employé(s)</em>
                            </span>
                            <ChevronRight size={14} className="ac-notif-chev" aria-hidden />
                          </button>
                        </li>
                      )}
                      {extraAlerts.map((a: any, idx: number) => (
                        <li key={`al-${a.kind}-${idx}`}>
                          <button type="button" className="ac-notif-item" onClick={() => { setShellNotifOpen(false); navigate(a.href || '/actions'); }}>
                            <span className={`ac-notif-ico ${a.severity === 'high' ? 'is-danger' : a.severity === 'medium' ? 'is-warn' : 'is-neutral'}`}>
                              <Bell size={15} aria-hidden />
                            </span>
                            <span className="ac-notif-copy">
                              <strong>{a.label}</strong>
                              <em>{String(a.kind || 'alerte').replace(/_/g, ' ')}</em>
                            </span>
                            <ChevronRight size={14} className="ac-notif-chev" aria-hidden />
                          </button>
                        </li>
                      ))}
                      {visibleCount === 0 && (
                        <li className="ac-notif-empty">
                          <span className="ac-notif-empty-ico"><Bell size={18} aria-hidden /></span>
                          <strong>Tout est à jour</strong>
                          <span>Aucune alerte ou demande en attente.</span>
                        </li>
                      )}
                    </ul>
                    <button type="button" className="ac-notif-all" onClick={() => { setShellNotifOpen(false); navigate('/actions'); }}>
                      <span>Voir la boîte d’actions</span>
                      <ArrowRight size={14} aria-hidden />
                    </button>
                  </div>
                </>
                );
              })()}
            </div>
            <TopbarUserMenu
              displayName={typeof getDisplayName === 'function' ? getDisplayName() : 'Utilisateur'}
              roleLabel={roleLabelFr(typeof getRole === 'function' ? getRole() : '')}
              initials={typeof getDisplayInitials === 'function' ? getDisplayInitials() : '?'}
              onLogout={logout}
            />
          </div>
        </header>
        </div>

      <main className="content">
        <ErrorBoundary label="desktop">
          <Suspense fallback={<DelayedRouteSkeleton variant={skeletonVariantForPath(location.pathname)} />}>
            {isFocusRoute ? (
              <SettingsSurfaceOrPage isSettings={location.pathname === '/settings' || location.pathname.startsWith('/settings/')}>
              <div className={`atlas-focus-layout${location.pathname === '/whats-new' ? ' atlas-focus-layout--centered' : ''}`}>
                <FocusSidebar
                  mobileOpen={focusSidebarOpen}
                  onOpenMobile={() => setFocusSidebarOpen(true)}
                  onCloseMobile={() => setFocusSidebarOpen(false)}
                  authenticated
                />
                <div className="atlas-focus-main">
                  <PageTransition>
                    {location.pathname === '/whats-new' ? (
                      <WhatsNew />
                    ) : location.pathname === '/about' ? (
                      <About />
                    ) : location.pathname === '/privacy' ? (
                      <Privacy />
                    ) : location.pathname === '/terms' ? (
                      <Terms />
                    ) : location.pathname === '/licenses' ? (
                      <Licenses />
                    ) : (
                      <Settings />
                    )}
                  </PageTransition>
                </div>
              </div>
              </SettingsSurfaceOrPage>
            ) : (
            <PageTransition>
            <Routes>
              <Route path="/dashboard" element={<Dashboard />} />
              {/* v0.7.5 — parent "/dashboard/*" : le reste "/" EST le dashboard
                  (un Navigate vers /dashboard rebouclait : même URL → re-render
                  infini → « Throttling navigation » + contenu vide). */}
              <Route path="/" element={<Dashboard />} />
              <Route path="/actions" element={<Actions />} />
              <Route path="/products" element={<Products />} />
              <Route path="/scan" element={<RoleGate allow={canManageStock()}><DesktopScanHandoff /></RoleGate>} />
              <Route path="/products/:id/historique" element={<ProductHistory />} />
              <Route path="/clients" element={<RoleGate allow={canOfficeWork()}><Clients /></RoleGate>} />
              <Route path="/employees" element={<RoleGate allow={canOfficeWork()}><Employees /></RoleGate>} />
              <Route path="/payroll" element={<RoleGate allow={canManagePayroll()}><Payroll /></RoleGate>} />
              <Route path="/attendance" element={<RoleGate allow={canOfficeWork()}><Attendance /></RoleGate>} />
              <Route path="/vendors" element={<RoleGate allow={canOfficeWork()}><Vendors /></RoleGate>} />
              <Route path="/quotes" element={<RoleGate allow={canOfficeWork()}><Quotes /></RoleGate>} />
              <Route path="/quick-sale" element={<RoleGate allow={canSell()}><QuickSale /></RoleGate>} />
              <Route path="/quick-sale/:id" element={<RoleGate allow={canSell()}><QuickSaleDetail /></RoleGate>} />
              <Route path="/invoices" element={<RoleGate allow={canOfficeWork()}><Invoices /></RoleGate>} />
              <Route path="/reimbursements" element={<RoleGate allow={canOfficeWork()}><Reimbursements /></RoleGate>} />
              <Route path="/invoices/:id" element={<RoleGate allow={canOfficeWork()}><InvoiceDetail /></RoleGate>} />
              <Route path="/bills" element={<RoleGate allow={canOfficeWork()}><Bills /></RoleGate>} />
              <Route path="/receipts" element={<RoleGate allow={canOfficeWork()}><Receipts /></RoleGate>} />
              <Route path="/balance" element={<RoleGate allow={canOfficeWork()}><Balance /></RoleGate>} />
              <Route path="/cash-shifts" element={<RoleGate allow={canSell()}><CashShifts /></RoleGate>} />
              <Route path="/reports" element={<RoleGate allow={canOfficeWork()}><Reports /></RoleGate>} />
              <Route path="/inventory-ops" element={<RoleGate allow={canAccessInventoryOps()}><InventoryOps /></RoleGate>} />
              <Route path="/settings" element={<Settings />} />
              {/* v0.7.7 — /about & /whats-new sont STRICTEMENT standalone
                  (PublicNav) : plus de topbar shell ni de bouton retour ici */}
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/terms" element={<Terms />} />
              <Route path="/licenses" element={<Licenses />} />
              <Route path="/m" element={<Navigate to="/dashboard" replace />} />
              <Route path="/m/scan" element={<Navigate to="/scan" replace />} />
              <Route path="/m/products" element={<Navigate to="/products" replace />} />
              <Route path="/m/vente" element={<Navigate to="/quick-sale" replace />} />
              <Route path="/m/bills" element={<Navigate to="/bills" replace />} />
              <Route path="/m/balance" element={<Navigate to="/balance" replace />} />
              <Route path="/m/employees" element={<Navigate to="/employees" replace />} />
              <Route path="/m/warehouse" element={<Navigate to="/inventory-ops" replace />} />
              <Route path="/m/invoice" element={<Navigate to="/quotes" replace />} />
              <Route path="/m/settings" element={<Navigate to="/settings" replace />} />
              <Route path="/m/agent" element={<Navigate to="/dashboard" replace />} />
              <Route path="/m/more" element={<Navigate to="/settings" replace />} />
              <Route path="/m/*" element={<Navigate to="/dashboard" replace />} />
              <Route path="/m-legacy" element={<Navigate to="/dashboard" replace />} />
              <Route path="*" element={<NotFoundRedirect />} />
            </Routes>
            </PageTransition>
            )}
          </Suspense>
        </ErrorBoundary>
      </main>
      <MobileBottomNav />
      <Suspense fallback={/^\/(?:settings|about|whats-new)(?:\/|$)/.test(location.pathname) ? null : <AtlasAgentDesktopFallback />}>
        <AtlasAgent />
      </Suspense>
      {!location.pathname.startsWith('/login') && !location.pathname.startsWith('/welcome') && (
        <Suspense fallback={null}><GuidedOnboarding /></Suspense>
      )}
      {!location.pathname.startsWith('/login') && (
        <Suspense fallback={null}><WhatsNewModal /></Suspense>
      )}
        </div>{/* ac-main-column */}
    </div>
    </>
  );
}

function PhonePcOnlyPage() {
  return (
    <div className="ph-restricted">
      <h1>Page non disponible sur mobile</h1>
      <p>
        Cette vue est réservée à la version ordinateur ou n&apos;est pas accessible dans le menu mobile.
        Utilisez l&apos;accueil terrain <strong>/m</strong> ou ouvrez Atlas Commerce sur ordinateur.
      </p>
      <Link to="/m" className="ph-primary">
        Aller à l&apos;accueil mobile
      </Link>
    </div>
  );
}

function PhoneShell() {
  const role = getRole();
  useEffect(() => {
    document.documentElement.classList.add('phone-shell');
    const isPwa =
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      (window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches) ||
      !!(window.navigator as any).standalone;
    document.documentElement.classList.toggle('atlas-pwa', !!isPwa);
    document.documentElement.dataset.pwa = isPwa ? '1' : '0';
    return () => {
      document.documentElement.classList.remove('phone-shell');
      document.documentElement.classList.remove('atlas-pwa');
      delete document.documentElement.dataset.pwa;
    };
  }, []);
  return (
    <>
      <AtlasLoadingBar />
      <ErrorBoundary label="phone">
        <Suspense fallback={<PhonePageFallback />}>
          <Routes>
            {/* Legal still readable on phone */}
            <Route path="/privacy" element={<Privacy />} />
            <Route path="/terms" element={<Terms />} />
            <Route path="/licenses" element={<Licenses />} />
            {/* Mobile terrain app */}
            <Route path="/m/*" element={<PhoneApp />} />
            <Route path="/m-legacy" element={<PhoneApp />} />
            {/* Default phone landing */}
            <Route path="/" element={<Navigate to="/m" replace />} />
            <Route path="/dashboard" element={<Navigate to="/m" replace />} />
            <Route path="/products" element={<Navigate to="/m/products" replace />} />
            <Route path="/scan" element={canManageStock() ? <Navigate to="/m/scan" replace /> : <PhonePcOnlyPage />} />
            <Route path="/quick-sale" element={canSell() ? <Navigate to="/m/vente" replace /> : <PhonePcOnlyPage />} />
            <Route path="/balance" element={canOpenPhoneBalance(role) ? <Navigate to="/m/balance" replace /> : <PhonePcOnlyPage />} />
            <Route path="/employees" element={canOpenPhoneEmployees(role) ? <Navigate to="/m/employees" replace /> : <PhonePcOnlyPage />} />
            <Route path="/settings" element={<Navigate to={{ pathname: "/m/settings", search: window.location.search, hash: window.location.hash }} replace />} />
            <Route path="/invoices" element={<RoleGate allow={canOfficeWork()}><div className="phone-invoice-page"><Link className="phone-invoice-back" to="/m">← Accueil mobile</Link><h1>Factures</h1><Invoices /></div></RoleGate>} />
            <Route path="/invoices/:id" element={<RoleGate allow={canOfficeWork()}><div className="phone-invoice-page"><Link className="phone-invoice-back" to="/invoices">← Factures</Link><h1>Détail facture</h1><InvoiceDetail /></div></RoleGate>} />
            {/* Other desktop routes remain available in the PC shell. */}
            <Route path="/*" element={<PhonePcOnlyPage />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
      <Suspense fallback={null}><WhatsNewModal /></Suspense>
    </>
  );
}

function Shell() {
  // v253 — phones are optimized again: narrow viewports, the native APK and
  // ?mode=phone get the purpose-built terrain app (/m: scan-first, offline
  // catalog, tab bar — minimized field experience), while PCs keep the full
  // ERP shell. Directive: phones minimize, PC keeps everything.
  const isPhone = useIsPhoneShell();
  return isPhone ? <PhoneShell /> : <DesktopShell />;
}


/** Unknown routes leave the shell (no sidebar / agent) and open standalone 404. */
function NotFoundRedirect() {
  const loc = useLocation();
  return <Navigate to="/404" replace state={{ attempted: loc.pathname + loc.search }} />;
}

/** Keeps <title> in sync with the current route (unique, ≤60 chars).
 * Uses window.location so it never depends on Router context (boot-safe).
 */
function PageTitleSync() {
  useEffect(() => {
    const sync = () => {
      try {
        applyPageTitle(window.location.pathname || '/', getLang());
      } catch { /* */ }
    };
    sync();
    window.addEventListener('popstate', sync);
    window.addEventListener(LANG_EVENT, sync);
    // React Router navigations don't always fire popstate — poll lightly
    const id = window.setInterval(sync, 800);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener(LANG_EVENT, sync);
      window.clearInterval(id);
    };
  }, []);
  return null;
}

function AppRouteViews() {
  const [focusDrawerOpen, setFocusDrawerOpen] = useState(false);
  const location = useLocation();
  const isPhone = useIsPhoneShell();
  const overlay = !isPhone && isFocusOverlayPath(location.pathname) && isLoggedIn() && isWelcomeCompleted();
  useEffect(() => { if (!overlay) setFocusDrawerOpen(false); }, [overlay]);
  const state = location.state as { backgroundLocation?: typeof location; restoredFocusLocation?: typeof location } | null;
  const saved = state?.backgroundLocation;
  const backgroundLocation = overlay
    ? saved && typeof saved.pathname === 'string' && saved.pathname.startsWith('/') && !saved.pathname.startsWith('//') && !isFocusOverlayPath(saved.pathname)
      ? saved
      : { pathname: '/dashboard', search: '', hash: '', state: null, key: 'focus-background' }
    : undefined;
  const restored = state?.restoredFocusLocation;
  const stableLocation = !overlay && restored && restored.pathname === location.pathname && restored.search === location.search && restored.hash === location.hash && typeof restored.key === 'string' ? restored : location;
  const title = location.pathname === '/about' ? 'À propos' : location.pathname === '/whats-new' ? 'Nouveautés' : location.pathname === '/privacy' ? 'Confidentialité' : location.pathname === '/terms' ? 'Conditions' : location.pathname === '/licenses' ? 'Licences' : 'Paramètres';
  return <>
          <Routes location={backgroundLocation || stableLocation}>
            <Route path="/login" element={<LoginGate />} />
            <Route path="/login/desktop" element={<Suspense fallback={null}><LoginDesktop /></Suspense>} />
            <Route path="/login/desktop-challenge" element={<Suspense fallback={null}><DesktopChallengePilot /></Suspense>} />
            <Route path="/login/desktop-phone" element={<Suspense fallback={null}><LoginDesktopPhone /></Suspense>} />
            <Route path="/login/qr" element={<Suspense fallback={null}><LoginQr /></Suspense>} />
            <Route path="/verify" element={<Suspense fallback={null}><EmailVerify /></Suspense>} />
            <Route path="/p/:ref" element={<Suspense fallback={null}><PublicProductLabel /></Suspense>} />
            <Route path="/welcome" element={<WelcomeGate />} />
            <Route element={<PublicLegalOutlet />}>
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/terms" element={<Terms />} />
              <Route path="/licenses" element={<Licenses />} />
            </Route>
            <Route path="/403" element={<div className="access-page-standalone"><AccessPage kind="forbidden" /></div>} />
            <Route path="/error/:code" element={<div className="access-page-standalone"><HttpErrorPage /></div>} />
            <Route path="/404" element={<div className="access-page-standalone"><AccessPage kind="not-found" /></div>} />
            <Route path="/whats-new" element={<WhatsNewRoute />} />
            <Route path="/about" element={<AboutRoute />} />
            <Route path="/support" element={<SupportRoute />} />
            <Route path="/supprot" element={<SupportRoute />} />
            <Route path="/android" element={<DownloadRoute />} />
            {/* v0.7.7 — l'ancienne page /download déménage sur /android */}
            <Route path="/download" element={<Navigate to="/android" replace />} />
            <Route path="/" element={<HomeRoute />} />
            <Route path="/desktop" element={<DesktopRoute />} />
            <Route path="/dashboard/*" element={<Protected><Shell /></Protected>} />
            <Route path="/*" element={<Protected><Shell /></Protected>} />
          </Routes>
    {overlay && <SettingsSurface title={title} returnTo={backgroundLocation!.pathname + backgroundLocation!.search + backgroundLocation!.hash} restoredLocation={backgroundLocation}>
      <div className="atlas-focus-layout">
        <FocusSidebar authenticated forceExpanded mobileOpen={focusDrawerOpen} onOpenMobile={() => setFocusDrawerOpen(true)} onCloseMobile={() => setFocusDrawerOpen(false)} />
        <div className="atlas-focus-main">
          <Suspense fallback={<PageSkeleton variant={location.pathname === '/about' ? 'about' : location.pathname === '/whats-new' ? 'changelog' : 'settings'} />}>
            {location.pathname === '/about' ? <About /> : location.pathname === '/whats-new' ? <WhatsNew /> : location.pathname === '/privacy' ? <Privacy /> : location.pathname === '/terms' ? <Terms /> : location.pathname === '/licenses' ? <Licenses /> : <Settings />}
          </Suspense>
        </div>
      </div>
    </SettingsSurface>}
  </>;
}

/** Public entry points keep working without a network session check. Authenticated
 * routes (including focus overlays) mount only after the session is checked. */
function SessionRouteViews() {
  const { pathname } = useLocation();
  const publicPath = pathname === '/' || pathname === '/desktop' || pathname === '/android' || pathname === '/download' || pathname === '/support' || pathname === '/supprot' || pathname === '/verify' || pathname === '/welcome' || pathname === '/403' || pathname === '/404' || pathname.startsWith('/error/') || pathname.startsWith('/login') || pathname.startsWith('/p/');
  const needsHydration = !!getToken() && isWelcomeCompleted() && !publicPath;
  const views = <><AppRouteViews /><GatedDemoChrome /></>;
  return needsHydration ? <SessionHydrationGate>{views}</SessionHydrationGate> : views;
}

export default function App() {
  // v0.7 — theme (html[data-theme]) must exist on EVERY route, login included:
  // the login brand pair and dark surfaces key off it (before, only the
  // DesktopShell mounted useTheme → login fell back to the black lockup).
  useTheme();
  return (
    <BrowserRouter>
      <AppDialogsProvider>
        <DemoProvider renderChrome={false}>
          <PageTitleSync />
          {/* v0.7.7 — panneau recherche dispo sur TOUTES les routes (publiques comprises) */}
          <GlobalSearchPanel />
          <SessionRouteViews />
          <CookieConsent />
        </DemoProvider>
      </AppDialogsProvider>
    </BrowserRouter>
  );
}
