import { MessageSquare as FollowMessageSquare } from 'lucide-react';
import { Camera as TriageCamera, Check as TriageCheck, Copy as TriageCopy, Eye as TriageEye, RefreshCw as TriageRefreshCw, Send as TriageSend, Trash2 as TriageTrash2, X as TriageX } from 'lucide-react';
import { RefreshCw as SweepRefreshCw, X as SweepX } from 'lucide-react';
import { demoAgentPrefix } from '../lib/demoAgentCache';
import ModelComingSoon from '../components/ui/ModelComingSoon';
/**
 * Phone-limited experience (APK + mobile browser).
 * Floor operator: scan, stock check, request product, see own sends.
 * Full ERP lives on PC shell only.
 */
import { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense, type ReactNode } from 'react';
import { NavLink, Navigate, Route, Routes, useNavigate, useLocation } from 'react-router-dom';
import { useStrictOfflineMode } from '../lib/useOfflineMode';
import { ArrowLeft, Settings, Sparkles, ShoppingCart, Search, ScanLine, RefreshCw, Grid2X2, List, Package, MessageSquarePlus, Plus, Send, ChevronRight, Bell, Minus, Trash2, CircleAlert, CircleCheck, CreditCard, ShieldCheck, Copy, ChevronDown, History, Hourglass, Globe, Palette, UserRound, Camera, X } from 'lucide-react';
import PhoneDeviceScan from './PhoneDeviceScan';
import PhoneClients from './PhoneClients';
import { PhoneEmployeeDetail, PhoneEmployeeDirectory } from './PhoneEmployees';
import PhoneSettings from './PhoneSettings';
import PhoneProfile from './PhoneProfile';
const PhoneWhatsNew = lazy(() => import('./PhoneWhatsNew'));
import PhoneDock, { canOpenPhoneBalance, canOpenPhoneClients, canOpenPhoneEmployees, phoneBackTarget, phoneDockItems, phoneShowsBack, showPhoneDock } from './PhoneDock';
import { usePhoneTheme } from './usePhoneTheme';
import { usePhoneTopBar } from './usePhoneTopBar';
import { api, getBase } from '../api';
import { preparePhonePreviewTurn, finishPhonePreviewTurn, reconcilePhoneReply, guardPhoneAgentClient, strictMessages } from './agentPreviewSync';
import { readPendingPhoneReply, savePendingPhoneReply, clearPendingPhoneReply, type PendingRead } from './agentPhonePending';
import { t as translate } from '../i18n/core';
import { AgentMarkdown } from '../components/agent/AgentMarkdown';
import { AgentClarification, parseClarification } from '../components/agent/AgentClarification';
import PhoneAgentActivity from './PhoneAgentActivity';
import { getUsername, getRole, getToken, isStockRole, canSell } from '../auth';
import type { UiScale } from '../lib/density';
import './phone.css';
import PageTransition from '../components/PageTransition';
import PhoneDialog from './PhoneDialog';
import { RowActionsMenu } from '../components/ui/RowActionsMenu';
import { isSafeInventoryCode } from './phoneScan';
import { phoneStockQuantity as stockOf, phoneStockThreshold as minOf, phoneStockIsLow } from './phoneStock';
import PageSkeleton from '../components/PageSkeleton';
import { AvatarImage } from '../components/ui/AvatarImage';
import { useProfileWarm } from '../lib/useProfileWarm';
import {
  cacheProducts,
  cacheLocations,
  cacheProductPlacements,
  listCachedLocations,
  listCachedProductPlacements,
  listOfflineInventoryOps,
  discardOfflineInventoryOp,
  lookupOffline,
  type QueuedOfflineInventoryOp,
  enqueueOutboxAndSync,
  countOutbox,
  countOfflineInventoryOps,
  flushOutbox,
  isOnline,
} from '../lib/offlineCatalog';
import {
  executeOrQueueOfflineInventoryOp,
  replayOfflineInventoryQueue,
} from '../lib/offlineInventoryClient';
import { startBarcodeScan, captureAndDecode, preloadBarcodeScanner, prepareZXing } from '../lib/barcodeScan';
import { IconInbox } from '../components/Icons';
import OfflineBanner from '../components/OfflineBanner';
import PhoneHome from './PhoneHome';
import ProductArtwork from '../components/ProductArtwork';
import ProductHistory from '../pages/ProductHistory';
import PhoneProductCreate from './PhoneProductCreate';
import { dualStockLabel } from '../lib/dualUnit';
import PhoneSkeleton from './PhoneSkeleton';
import PhoneQuickActions from './PhoneQuickActions';
import PhoneOnboarding from './PhoneOnboarding';
import AtlasAgentMascot from './AtlasAgentMascot';
import { AtlasLoader } from '../components/brand/AtlasLoader';
import { getScanPreference, phoneScanFeedback } from './phoneScanPreferences';
import { PhoneKpiStrip, SCAN_KPIS } from './PhoneKpis';
import { keyboardInset } from './keyboardViewport';
import Select from '../components/ui/Select';


type Product = {
  id: number;
  name: string;
  sku?: string;
  barcode?: string;
  category?: string;
  stock_quantity?: number;
  unit?: string | null;
  secondary_unit?: string | null;
  secondary_unit_factor?: number | null;
  stock?: number;
  min_stock?: number;
  low_stock_threshold?: number | null;
  track_inventory?: number | boolean | null;
  unit_price?: number;
  price?: number;
  image_url?: string | null;
  image_inline_large?: number;
};

type Action = {
  id: number;
  type: string;
  title: string;
  detail: string;
  status: string;
  created_at: string;
  barcode?: string;
  meta_json?: string | null;
  created_by?: string | null;
  completed_by?: string | null;
};

const Balance = lazy(() => import('../pages/Balance'));
const PhoneBalance = lazy(() => import('./PhoneBalance'));

const PHONE_CART_KEY = 'atlas-phone-cart';

function addToPhoneCart(productId: number) {
  try {
    const raw = sessionStorage.getItem(PHONE_CART_KEY);
    const cart = raw ? JSON.parse(raw) as Record<string, number> : {};
    const key = String(productId);
    cart[key] = Number(cart[key] || 0) + 1;
    sessionStorage.setItem(PHONE_CART_KEY, JSON.stringify(cart));
  } catch { /* session storage may be unavailable in private WebViews */ }
}

function loadPhoneCart(): Record<number, number> {
  try {
    const raw = sessionStorage.getItem(PHONE_CART_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return Object.fromEntries(
      Object.entries(parsed).map(([id, qty]) => [Number(id), Number(qty) || 0])
    );
  } catch {
    return {};
  }
}

function savePhoneCart(cart: Record<number, number>) {
  try {
    sessionStorage.setItem(PHONE_CART_KEY, JSON.stringify(cart));
  } catch { /* */ }
}

function priceOf(p: Product) {
  return Number(p.unit_price ?? p.price ?? 0);
}

/* ─── v255 — Phone = twin of the Android app.
 * Role labels & scope summaries copied verbatim from the native Roles.kt so
 * both clients speak with the exact same words. ─── */
function androidRoleLabel(role: string | null | undefined): string {
  const r = String(role || '').trim().toLowerCase();
  if (r === 'owner') return 'Propriétaire (Admin)';
  if (r === 'admin') return 'Administrateur';
  if (r === 'secretaire') return 'Secrétaire · Ventes';
  if (r === 'stock' || r === 'magasinier') return 'Magasinier · Stock';
  return 'Opérateur';
}

function androidScopeSummary(role: string | null | undefined): string {
  const r = String(role || '').trim().toLowerCase();
  if (r === 'owner' || r === 'admin') return 'Accès complet : création directe produits, validations, finances & alertes globales';
  if (r === 'secretaire') return 'Accès Ventes & Caisse : facturation, stock & envoi direct des nouveaux produits à l\u2019Admin';
  if (r === 'stock' || r === 'magasinier') return 'Accès Entrepôt : inventaire, ajustements stock & demandes envoyées directement à l\u2019Admin';
  return 'Accès Opérateur : consultation catalogue, scan & demandes transmises à l\u2019Admin';
}

/** Top bar title = current tab label, exactly like the Android AtlasTopBar. */
const TAB_TITLES: [string, string][] = [
  ['/m/products', 'Produits'],
  ['/m/scan', 'Scan'],
  ['/m/vente', 'Vente'],
  ['/m/agent', 'Atlas Agent'],
  ['/m/inbox', 'Notifications'],
  ['/m/device-scan', 'Scanner un appareil'],
  ['/m/settings/whats-new', 'Mises à jour des versions'],
  ['/m/settings', 'Paramètres'],
  ['/m/profile', 'Mon profil'],
  ['/m/warehouse', 'Entrepôt'],
  ['/m/bills', 'Achats'],
  ['/m/balance', 'Balance'],
  ['/m/clients', 'Clients'],
  ['/m/employees', 'Employés'],
  ['/m/invoice', 'Devis'],
  ['/m/more', 'Plus'],
];
function tabTitleFor(pathname: string): string {
  const p = pathname.replace(/\/+$/, '') || '/m';
  if (/^\/m\/products\/\d+\/historique$/.test(p)) return 'Historique du produit';
  for (const [prefix, title] of TAB_TITLES) {
    if (p === prefix || p.startsWith(`${prefix}/`)) return title;
  }
  return 'Accueil';
}

export default function PhoneApp() {
  const strictOffline = useStrictOfflineMode();
  useProfileWarm();
  useEffect(() => {
    // Mobile is always comfortable (tap targets). Only the DOM flag changes, so a
    // desktop « Compacte » choice saved on this device is kept for the desktop.
    try {
      document.documentElement.dataset.density = 'comfortable';
      document.documentElement.dataset.uiDensity = 'comfortable';
      document.documentElement.classList.remove('density-compact');
    } catch { /* */ }
  }, []);

  const location = useLocation();
  const [products, setProducts] = useState<Product[]>([]);
  const [actions, setActions] = useState<Action[]>([]);
  const [pending, setPending] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [booting, setBooting] = useState(true);
  const [productLoading, setProductLoading] = useState(true);
  const [productReady, setProductReady] = useState(false);
  const [productError, setProductError] = useState(false);
  const [actionsLoading, setActionsLoading] = useState(true);
  const [actionsReady, setActionsReady] = useState(false);
  const [actionsError, setActionsError] = useState(false);
  const productGeneration = useRef(0);
  const actionGeneration = useRef(0);
  const [quickOpen, setQuickOpen] = useState(false);
  const [scanDialogOpen, setScanDialogOpen] = useState(false);
  useEffect(() => { setQuickOpen(false); }, [location.pathname]);
  const navigate = useNavigate();

  const show = useCallback((m: string) => {
    setToast(m);
    window.setTimeout(() => setToast(null), 2500);
  }, []);

  useEffect(() => {
    let stopped = false;
    let flushPromise: Promise<void> | null = null;
    const flush = () => {
      if (stopped || !isOnline()) return Promise.resolve();
      if (flushPromise) return flushPromise;
      flushPromise = (async () => {
        try {
          const result = await replayOfflineInventoryQueue();
          if (stopped) return;
          window.dispatchEvent(new Event('atlas-offline-inventory-updated'));
          if (result.applied > 0) show(`${result.applied} mouvement(s) synchronisé(s)`);
          if (result.conflicts > 0) show(`${result.conflicts} conflit(s) — ouvrez la file hors ligne pour réconcilier`);
          if (result.failed > 0) show(`${result.failed} opération(s) à corriger ou retirer de la file`);
          if (result.blocked > 0) show(`${result.blocked} opération(s) bloquée(s) — reconnectez-vous au compte et serveur d’origine`);
        } catch { /* the queue remains durable for the next online/visibility event */ }
      })().finally(() => { flushPromise = null; });
      return flushPromise;
    };
    const onVisibility = () => { if (document.visibilityState === 'visible') void flush(); };
    const onMessage = (event: MessageEvent) => { if (event.data?.type === 'FLUSH_OUTBOX') void flush(); };
    void flush();
    window.addEventListener('online', flush);
    document.addEventListener('visibilitychange', onVisibility);
    if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', onMessage);
    return () => {
      stopped = true;
      window.removeEventListener('online', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      if (navigator.serviceWorker) navigator.serviceWorker.removeEventListener('message', onMessage);
    };
  }, [show]);

  const refresh = useCallback(async (target: 'all' | 'products' | 'actions' = 'all') => {
    const bounded = <T,>(promise: Promise<T>) => new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('timeout')), 10_000);
      promise.then(value => { window.clearTimeout(timer); resolve(value); }, error => { window.clearTimeout(timer); reject(error); });
    });
    const tasks: Promise<void>[] = [];
    if (target !== 'actions') {
      const generation = ++productGeneration.current; setProductLoading(true); setProductError(false);
      tasks.push((async () => {
        try {
          const result = await bounded(api.getProducts({ include_variants: true, fields: 'mobile', limit: 400 }));
          if (generation !== productGeneration.current) return;
          if (!Array.isArray(result.data)) throw new Error('invalid catalog');
          setProducts(result.data as Product[]); setProductReady(true);
          void cacheProducts(result.data).catch(() => {});
        } catch { if (generation === productGeneration.current) setProductError(true); }
        finally { if (generation === productGeneration.current) setProductLoading(false); }
      })());
    }
    if (target !== 'products') {
      const generation = ++actionGeneration.current; setActionsLoading(true); setActionsError(false);
      tasks.push((async () => {
        const [actionsResult, statsResult] = await Promise.allSettled([bounded(api.listMobileActions({ status: 'all', limit: 40, noStore: true })), bounded(api.getMobileActionStats(true))]);
        if (generation !== actionGeneration.current) return;
        if (actionsResult.status === 'fulfilled' && Array.isArray(actionsResult.value.data)) { setActions(actionsResult.value.data as Action[]); setActionsReady(true); }
        else setActionsError(true);
        if (statsResult.status === 'fulfilled') setPending(Number(statsResult.value.data?.pending || 0));
        setActionsLoading(false);
      })());
    }
    await Promise.all(tasks); setBooting(false);
  }, []);

  useEffect(() => {
    const bootTimer = window.setTimeout(() => setBooting(false), 6000);
    void refresh();
    // Refresh pending activity while the app is visible; do not repeatedly reload the catalog or locations.
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh('actions'); }, 90000);
    void api.getStockLocations().then(loc => cacheLocations((loc as any).data || [])).catch(() => {});
    const flush = async () => {
      if (!isOnline()) return;
      try {
        const r = await flushOutbox(async (item) => {
          try {
            // Phase 3/4: offline stock adjustments → real stock API
            if (item.type === 'stock_adjust' && item.product_id) {
              const delta = Number(item.meta?.delta ?? 0);
              if (!Number.isFinite(delta) || delta === 0) return true; // drop noop
              const abs = Math.abs(delta);
              await api.adjustStock(Number(item.product_id), {
                quantity: abs,
                type: delta < 0 ? 'out' : 'in',
                reason: String(item.meta?.reason || item.detail || 'Ajustement hors ligne'),
                location_id: item.meta?.location_id ? Number(item.meta.location_id) : undefined,
              });
              return true;
            }
            await api.createMobileAction({
              type: item.type,
              title: item.title,
              detail: item.detail,
              barcode: item.barcode,
              product_id: item.product_id,
              meta: item.meta,
              created_by: 'mobile-offline',
            });
            return true;
          } catch { return false; }
        });
        if (r.sent > 0) {
          show(`${r.sent} action(s) synchronisée(s)`);
          await refresh();
        } else if (r.failed > 0) {
          show(`${r.failed} action(s) en échec — réessayez une fois en ligne`);
        }
      } catch { /* ignore */ }
    };
    (window as any).__atlasFlushOutbox = flush;
    flush();
    window.addEventListener('online', flush);
    const onInventoryUpdated = () => { if (isOnline()) void refresh('products'); };
    window.addEventListener('atlas-offline-inventory-updated', onInventoryUpdated);
    // Background Sync (Chrome/Android) → SW posts FLUSH_OUTBOX
    const onMsg = (ev: MessageEvent) => {
      if (ev.data?.type === 'FLUSH_OUTBOX') void flush();
    };
    if (navigator.serviceWorker) {
      navigator.serviceWorker.addEventListener('message', onMsg);
    }
    return () => {
      window.clearTimeout(bootTimer);
      productGeneration.current++; actionGeneration.current++;
      clearInterval(t);
      if ((window as any).__atlasFlushOutbox === flush) delete (window as any).__atlasFlushOutbox;
      window.removeEventListener('online', flush);
      window.removeEventListener('atlas-offline-inventory-updated', onInventoryUpdated);
      if (navigator.serviceWorker) {
        navigator.serviceWorker.removeEventListener('message', onMsg);
      }
    };
  }, [refresh]);

  const allowSell = canSell();
  const [theme, applyTheme] = usePhoneTheme();
  const [, setProfileTick] = useState(0);
  const [animations, setAnimations] = useState(() => { try { return localStorage.getItem('atlas_phone_animations') !== 'off'; } catch { return true; } });
  const [compact, setCompact] = useState(() => { try { return localStorage.getItem('atlas_phone_density') === 'compact'; } catch { return false; } });
  const [phoneScale, setPhoneScale] = useState<UiScale>(() => { try { const value = localStorage.getItem('atlas_phone_scale'); return value === 'sm' || value === 'lg' ? value : 'md'; } catch { return 'md'; } });
  const [startTab, setStartTab] = useState(() => { try { return localStorage.getItem('atlas_phone_start_tab') || '/m'; } catch { return '/m'; } });
  const applyAnimations = (enabled: boolean) => { setAnimations(enabled); try { localStorage.setItem('atlas_phone_animations', enabled ? 'on' : 'off'); } catch { /* use session preference */ } };
  const applyCompact = (enabled: boolean) => { setCompact(enabled); try { localStorage.setItem('atlas_phone_density', enabled ? 'compact' : 'comfort'); } catch { /* use session preference */ } };
  const applyPhoneScale = (scale: UiScale) => { setPhoneScale(scale); try { localStorage.setItem('atlas_phone_scale', scale); } catch { /* use session preference */ } };
  const applyStartTab = (path: string) => { if (!phoneDockItems(getRole()).some(item => item.path === path)) return; setStartTab(path); try { localStorage.setItem('atlas_phone_start_tab', path); } catch { /* use session preference */ } };
  const startHandled = useRef(false);
  useEffect(() => {
    if (startHandled.current) return;
    startHandled.current = true;
    if ((location.pathname === '/m' || location.pathname === '/m/') && !location.search && startTab !== '/m' && phoneDockItems(getRole()).some(item => item.path === startTab)) navigate(startTab, { replace: true });
  }, [location.pathname, location.search, navigate, startTab]);
  const hasDock = showPhoneDock(location.pathname);
  const showBack = phoneShowsBack(location.pathname);
  const lastMainTab = useRef('/m');
  const pathname = location.pathname.replace(/\/+$/, '') || '/m';
  const closeQuickMenu = useCallback(() => setQuickOpen(false), []);
  const [topCollapsed, setTopCollapsed] = usePhoneTopBar(pathname, closeQuickMenu);
  if (['/m', '/m/scan', '/m/products', '/m/balance', '/m/employees'].includes(pathname)) lastMainTab.current = pathname;
  const parentTarget = phoneBackTarget(pathname);
  const backTarget = pathname === '/m/settings' && location.state?.phoneBack === '/m/profile'
    ? '/m/profile' : parentTarget === '/m' ? lastMainTab.current : parentTarget;

  return (
    <div data-phone-scale={phoneScale} className={`phone-root${scanDialogOpen ? ' phone-root--dialog-open' : ''}${hasDock ? '' : ' phone-root--no-dock'}${animations ? '' : ' phone-root--no-motion'}${compact ? ' phone-root--compact' : ''}`}>
      <OfflineBanner />
      {pathname !== '/m/agent' && <header className={`phone-topbar${topCollapsed ? ' is-collapsed' : ''}`}>
        {/* Minimised bar = title pill only: no back button (tap the pill to expand, then go back). */}
        {showBack && !topCollapsed && <button type="button" className="ph-top-back" aria-label="Retour" onClick={() => navigate(backTarget)}><ArrowLeft size={21} /></button>}
        {topCollapsed ? <button type="button" className="ph-top-expand" aria-label={`Développer la barre : ${tabTitleFor(pathname)}`} onClick={() => setTopCollapsed(false)}>{tabTitleFor(pathname)}</button> : <>
        <div className="pt-titles">
          <span className="pt-title">{tabTitleFor(location.pathname)}</span>
          {/^\/m\/products\/\d+\/historique\/?$/.test(location.pathname) && <small className="ph-top-subtitle">Détails et mouvements de stock</small>}
        </div>
        {!showBack && <div className="phone-top-actions">
          {!strictOffline && <button type="button" className="ph-top-agent" aria-label="Ouvrir Atlas Agent" onClick={() => navigate('/m/agent')}><Sparkles size={21} aria-hidden="true" /></button>}
          <PhoneQuickActions open={quickOpen} setOpen={setQuickOpen} pending={pending} allowSell={allowSell} allowClients={canOpenPhoneClients(getRole())} onNavigate={navigate} />
          <button
            type="button"
            className="phone-avatar phone-profile-btn"
            aria-label="Mon profil"
            onClick={() => navigate('/m/profile')}
          >
            <AvatarImage className="phone-avatar-img" />
          </button>
        </div>}
        {pathname === '/m/profile' && <button type="button" className="ph-top-settings" aria-label="Paramètres" onClick={() => navigate('/m/settings', { state: { phoneBack: '/m/profile' } })}><Settings size={20} aria-hidden="true" /></button>}
        </>}
      </header>}

      {booting && pathname !== '/m/agent' && (
        <div className="ph-boot-strip">
          Synchronisation…
        </div>
      )}
      <main className={`phone-main${location.pathname.replace(/\/+$/, '') === '/m/agent' ? ' phone-main--agent' : ''}`}>
        <PhonePageFrame agent={pathname === '/m/agent'} disabled={!animations}>
        <Routes>
          <Route
            path="/"
            element={
              <PhoneHome />
            }
          />
          <Route
            path="/scan"
            element={
              <PhoneScan
                products={products}
                onDecisionVisibilityChange={setScanDialogOpen}
                onSent={async () => {
                  show('Envoyé au PC');
                  await refresh('actions');
                }}
                onToast={show}
              />
            }
          />
          <Route
            path="/products"
            element={<PhoneProduits products={products} actions={actions} loading={productLoading} ready={productReady} error={productError} actionsLoading={actionsLoading} actionsReady={actionsReady} actionsError={actionsError} onRefresh={(target) => refresh(target)} onToast={show} />}
          />
          <Route path="/products/:id/historique" element={<ProductHistory mobile onProductUpdated={() => void refresh('products')} />} />
          <Route
            path="/inbox"
            element={<PhoneBoîte actions={actions} actionsLoading={actionsLoading} actionsReady={actionsReady} actionsError={actionsError} onRefresh={() => void refresh('actions')} />}
          />
          <Route
            path="/vente"
            element={
              allowSell ? (
                <PhoneVente
                  products={products} ready={productReady} error={productError} onRefresh={() => void refresh('products')}
                  onDone={async (msg) => {
                    show(msg || 'Vente encaissée');
                    await refresh('products');
                  }}
                  onToast={show}
                />
              ) : (
                <div className="phone-panel"><p className="ph-perm-banner">Rôle magasinier : pas de vente. Utilisez Scan ou Produits.</p></div>
              )
            }
          />
          <Route path="/balance" element={canOpenPhoneBalance(getRole()) ? <Suspense fallback={<PageSkeleton variant="phone" />}>{canOpenPhoneEmployees(getRole()) ? <PhoneBalance /> : <div className="phone-web-page"><Balance /></div>}</Suspense> : <div className="phone-panel"><p>Cette page n’est pas disponible pour votre rôle.</p></div>} />
          <Route path="/clients" element={canOpenPhoneClients(getRole()) ? <PhoneClients onToast={show} /> : <div className="phone-panel"><p>Cette page n’est pas disponible pour votre rôle.</p></div>} />
          <Route path="/employees" element={canOpenPhoneEmployees(getRole()) ? <PhoneEmployeeDirectory /> : <div className="phone-panel"><p>Cette page n’est pas disponible pour votre rôle.</p></div>} />
          <Route path="/employees/:id" element={canOpenPhoneEmployees(getRole()) ? <PhoneEmployeeDetail /> : <div className="phone-panel"><p>Cette page n’est pas disponible pour votre rôle.</p></div>} />
          <Route path="/profile" element={<PhoneProfile onChanged={() => setProfileTick(tick => tick + 1)} preferences={{ theme, onTheme: applyTheme, animations, onAnimations: applyAnimations, compact, onCompact: applyCompact, scale: phoneScale, onScale: applyPhoneScale, startTab, onStartTab: applyStartTab }} />} />
          <Route path="/settings" element={<PhoneSettings theme={theme} onTheme={applyTheme} animations={animations} onAnimations={applyAnimations} compact={compact} onCompact={applyCompact} scale={phoneScale} onScale={applyPhoneScale} startTab={startTab} onStartTab={applyStartTab} />} />
          <Route path="/settings/whats-new" element={<Suspense fallback={<PageSkeleton variant="phone" />}><PhoneWhatsNew /></Suspense>} />
          <Route path="/agent" element={strictOffline ? <Navigate to="/m" replace /> : <PhoneAgentMobile onNavigate={path => navigate(path)} onBack={() => navigate(backTarget)} onTheme={applyTheme} onProductCreated={direct => { show(direct ? 'Produit créé au catalogue' : 'Demande envoyée à l’Admin'); void refresh(direct ? 'products' : 'actions'); }} />} />
          <Route path="/device-scan" element={<PhoneDeviceScan />} />

          <Route
            path="*"
            element={
              <div className="ph-restricted">
                <h1>Page non disponible sur mobile</h1>
                <p>
                  Seules les pages accessibles depuis la barre du haut et la barre du bas sont disponibles sur mobile.
                </p>
                <button type="button" className="ph-primary" onClick={() => navigate('/m')}>
                  Retour à l&apos;accueil
                </button>
              </div>
            }
          />
        </Routes>
        </PhonePageFrame>
      </main>

      {hasDock && <PhoneDock role={getRole()} />}
      {toast && <div className="phone-toast">{toast}</div>}
      <PhoneOnboarding />
    </div>
  );
}

export function PhoneScan({
  onSent, onToast, onDecisionVisibilityChange,
}: {
  products: Product[]; onSent: () => void; onToast: (m: string) => void;
  onDecisionVisibilityChange: (open: boolean) => void;
}) {
  const [code, setCode] = useState('');
  /** The manual barcode / SKU card only appears once a camera or photo scan failed. */
  const [scanFailed, setScanFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [hubSnap, setHubSnap] = useState<any>(null);
  const [outboxN, setOutboxN] = useState(0);
  const [camPermission, setCamPermission] = useState<'unknown' | 'granted' | 'denied' | 'unavailable'>('unknown');
  const readerRef = useRef<HTMLDivElement | null>(null);
  const scanStopRef = useRef<(() => void) | null>(null);
  const cameraGeneration = useRef(0);
  const [decision, setDecision] = useState<null | {
    code: string;
    found: Product | null;
    offline: boolean;
  }>(null);
  const [addNow, setAddNow] = useState(false);
  useEffect(() => {
    onDecisionVisibilityChange(!!decision && (decision.found ? !addNow : addNow));
    return () => onDecisionVisibilityChange(false);
  }, [decision, addNow, onDecisionVisibilityChange]);
  const [countedStock, setCountedStock] = useState('');
  const [scanOpKind, setScanOpKind] = useState<'count' | 'receive' | 'issue'>('count');
  const [scanLocs, setScanLocs] = useState<Array<{ id: number; name: string; code: string; quantity?: number; revision?: number }>>([]);
  const [scanLocId, setScanLocId] = useState<number>(0);
  const [scanPendingOps, setScanPendingOps] = useState(0);
  const [scanConflictOps, setScanConflictOps] = useState(0);
  const [scanFailedOps, setScanFailedOps] = useState(0);
  const [scanBlockedOps, setScanBlockedOps] = useState(0);
  const [scanQueueItems, setScanQueueItems] = useState<QueuedOfflineInventoryOp[]>([]);
  const [scanConflict, setScanConflict] = useState<{ current_quantity: number; current_revision: number; message: string } | null>(null);
  const [np, setNp] = useState({ name: '', sku: '', barcode: '', price: '', stock: '0', image_data_url: '' });
  const navigate = useNavigate();
  const scanLocation = useLocation();

  // Warm scanner script while the user is on this screen (faster first Caméra).
  useEffect(() => {
    preloadBarcodeScanner();
  }, []);

  const stopCamera = () => {
    cameraGeneration.current++;
    try { scanStopRef.current?.(); } catch { /* camera cleanup is best-effort */ }
    scanStopRef.current = null;
    if (readerRef.current) readerRef.current.innerHTML = '';
    setScanning(false);
  };

  useEffect(() => () => stopCamera(), []);

  const closeDecision = () => {
    if (busy) return;
    setDecision(null);
    setAddNow(false);
    setCountedStock('');
  };


  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      try {
        const [n, inv, items] = await Promise.all([countOutbox(), countOfflineInventoryOps(), listOfflineInventoryOps()]);
        if (!stopped) {
          setOutboxN(n);
          setScanPendingOps(inv.pending);
          setScanConflictOps(inv.conflicts);
          setScanFailedOps(inv.failed);
          setScanBlockedOps(inv.blocked);
          setScanQueueItems(items);
        }
      } catch { /* */ }
      try {
        if (isOnline()) {
          const res = await api.getHubSnapshot();
          if (!stopped) setHubSnap(res.data);
        }
      } catch { /* */ }
    };
    void tick();
    const onOnline = () => { void tick(); };
    const onQueueUpdated = () => { void tick(); };
    window.addEventListener('online', onOnline);
    window.addEventListener('atlas-offline-inventory-updated', onQueueUpdated);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void tick();
    }, 90000);
    const onVisibility = () => { if (document.visibilityState === 'visible') void tick(); };
    document.addEventListener('visibilitychange', onVisibility);
    // Preload WASM scanner engine (P3)
    void prepareZXing().catch(() => { /* scanner fallback stays available */ });
    return () => {
      stopped = true;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('atlas-offline-inventory-updated', onQueueUpdated);
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    const pid = decision?.found?.id;
    if (!pid) return;
    let cancelled = false;
    setScanConflict(null);
    const apply = (list: Array<{ id: number; name: string; code: string; quantity?: number; revision?: number }>) => {
      if (cancelled) return;
      setScanLocs(list);
      setScanLocId((current) => list.length && !list.some((location) => location.id === current) ? list[0].id : current);
    };
    const load = async () => {
      if (isOnline()) {
        try {
          const res = await api.getStockLocationsForProduct(pid);
          const list = (res.data || []).map((location) => ({
            id: Number(location.id),
            name: String(location.name || ''),
            code: String(location.code || ''),
            quantity: location.quantity == null ? undefined : Number(location.quantity),
            revision: location.revision == null ? undefined : Number(location.revision),
          }));
          apply(list);
          void cacheProductPlacements(pid, list).catch(() => {});
          return;
        } catch { /* fall through to the last product-specific cache */ }
      }
      try {
        const cachedPlacements = await listCachedProductPlacements(pid);
        if (cachedPlacements.length) {
          apply(cachedPlacements.map((location: any) => ({
            id: Number(location.location_id),
            name: String(location.name || ''),
            code: String(location.code || ''),
            quantity: location.quantity != null && Number.isFinite(Number(location.quantity)) ? Number(location.quantity) : undefined,
            revision: location.revision != null && Number.isInteger(Number(location.revision)) ? Number(location.revision) : undefined,
          })));
          return;
        }
        const cachedLocations = await listCachedLocations();
        apply(cachedLocations.map((location: any) => ({
          id: Number(location.id),
          name: String(location.name || ''),
          code: String(location.code || ''),
        })));
      } catch { apply([]); }
    };
    void load();
    return () => { cancelled = true; };
  }, [decision?.found?.id]);

  const startCamera = async () => {
    if (busy) return;
    stopCamera();
    const generation = cameraGeneration.current;
    try {
      setDecision(null);
      setAddNow(false);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCamPermission('unavailable');
        setScanFailed(true);
        onToast('Caméra non supportée sur cet appareil — saisissez le code');
        return;
      }
      setScanning(true);
      // Wait two frames so readerRef mounts with scanning UI
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))));
      if (generation !== cameraGeneration.current) return;
      const reader = readerRef.current;
      if (!reader) {
        onToast('Caméra non prête — réessayez ou saisissez le code');
        setScanFailed(true);
        setScanning(false);
        return;
      }
      reader.innerHTML = '';
      const stop = await startBarcodeScan(
        reader,
        (scanned) => {
          if (generation !== cameraGeneration.current) return;
          const text = String(scanned || '').trim();
          if (!text) return;
          setCamPermission('granted');
          setCode(text);
          if (isSafeInventoryCode(text)) phoneScanFeedback();
          stopCamera();
          void resolveCode(text);
        },
        (msg) => {
          if (generation !== cameraGeneration.current) return;
          setScanFailed(true);
          onToast(msg);
        }
      );
      if (generation !== cameraGeneration.current) { stop(); return; }
      scanStopRef.current = stop;
      setCamPermission('granted');
    } catch (e: any) {
      if (generation !== cameraGeneration.current) return;
      stopCamera();
      setScanFailed(true);
      const name = String(e?.name || '');
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCamPermission('denied');
        onToast('Permission caméra refusée — autorisez-la dans Réglages, ou saisissez le code');
      } else {
        onToast(e?.message || 'Caméra indisponible — saisissez le code');
      }
    }
  };

  useEffect(() => { if (getScanPreference('autoCamera')) void startCamera(); }, []);

  const resolveCode = async (raw: string) => {
    const c = raw.trim();
    if (!c) return;
    if (!isSafeInventoryCode(c)) {
      onToast('Ce scanner est réservé aux codes produit. Utilisez la connexion d’appareil pour un QR de connexion.');
      return;
    }
    setBusy(true);
    // Always clear previous modal so only ONE popup shows
    setDecision(null);
    setAddNow(false);
    setCountedStock('');
    try {
      let found: Product | null = null;
      let offline = false;
      if (isOnline()) {
        try {
          const res = await api.scanBarcode(c);
          found = (res as any).data as Product;
        } catch (e: any) {
          if (e.status === 404 || e.code === 'NOT_FOUND') {
            found = (await lookupOffline(c)) as Product | null;
            offline = !!found;
          } else {
            found = (await lookupOffline(c)) as Product | null;
            offline = !!found;
            if (!found && isOnline()) { onToast('Recherche indisponible. Réessayez avant de créer un produit.'); return; }
            if (!found) offline = true;
          }
        }
      } else {
        found = (await lookupOffline(c)) as Product | null;
        offline = true;
      }
      if (!found && isOnline()) {
        found = (await lookupOffline(c)) as Product | null;
      }
      if (found) {
        setCountedStock(String(stockOf(found)));
        setAddNow(false);
        setDecision({ code: c, found, offline: !isOnline() || offline });
      } else {
        setNp((s) => ({ ...s, barcode: c, sku: c.slice(-8) }));
        setAddNow(true);
        setDecision({ code: c, found: null, offline: !isOnline() || offline });
      }
    } catch (e: any) {
      onToast(e.message || 'Erreur scan');
    } finally {
      setBusy(false);
    }
  };

  const queueOrSend = async (payload: {
    type: 'scan' | 'stock_check' | 'new_product' | 'invoice';
    title: string;
    detail?: string;
    barcode?: string;
    product_id?: number;
    meta?: Record<string, unknown>;
  }) => {
    if (!isOnline()) {
      await enqueueOutboxAndSync(payload);
      onToast('Hors ligne — action mise en file d\'attente');
      setDecision(null);
      setAddNow(false);
      setCountedStock('');
      return;
    }
    await api.createMobileAction({ ...payload, created_by: 'mobile' });
    await onSent();
    setDecision(null);
    setAddNow(false);
    setCountedStock('');
  };

  const confirmFound = async () => {
    if (!decision?.found || !canSell()) return;
    const f = decision.found;
    setBusy(true);
    try {
      addToPhoneCart(f.id);
      onToast(`${f.name} ajouté au panier`);
      setDecision(null);
      setAddNow(false);
      navigate(scanLocation.state?.returnToSale === true ? '/m/vente' : '/m/invoice');
      setCode('');
    } catch (e: any) {
      onToast(e.message || 'Erreur envoi');
    } finally {
      setBusy(false);
    }
  };

  /** Exécuter un mouvement terrain (receive / issue / count) sur l'emplacement choisi */
  const submitScanOfflineOp = async () => {
    if (!decision?.found) return;
    if (!scanLocId) {
      onToast('Sélectionnez un emplacement');
      return;
    }
    const val = Number(countedStock);
    if (!Number.isFinite(val) || (scanOpKind === 'count' ? val < 0 : val <= 0)) {
      onToast(scanOpKind === 'count' ? 'Saisissez une quantité comptée (≥ 0)' : 'Saisissez une quantité (> 0)');
      return;
    }
    const loc = scanLocs.find((l) => l.id === scanLocId);
    if (!loc || !Number.isFinite(loc.quantity) || !Number.isInteger(loc.revision) || Number(loc.revision) < 0) {
      onToast('Stock/révision non mis en cache pour ce produit — reconnectez-vous avant le mouvement.');
      return;
    }
    setBusy(true);
    setScanConflict(null);
    try {
      const outcome = await executeOrQueueOfflineInventoryOp({
        kind: scanOpKind,
        product_id: decision.found.id,
        location_id: scanLocId,
        quantity_delta: scanOpKind === 'count' ? undefined : val,
        counted_quantity: scanOpKind === 'count' ? val : undefined,
        observed_quantity: Number(loc.quantity),
        observed_revision: Number(loc.revision),
        note: `Scan mobile · ${decision.code}`,
        product_name: decision.found.name,
        location_name: loc?.name,
      });
      const [counts, queueItems] = await Promise.all([countOfflineInventoryOps(), listOfflineInventoryOps()]);
      setScanPendingOps(counts.pending);
      setScanConflictOps(counts.conflicts);
      setScanFailedOps(counts.failed);
      setScanBlockedOps(counts.blocked);
      setScanQueueItems(queueItems);
      if (outcome.state === 'applied') {
        setDecision(null);
        setCountedStock('');
        setCode('');
        onSent();
        window.dispatchEvent(new Event('atlas-offline-inventory-updated'));
        onToast(`Stock mis à jour (rév. ${outcome.data?.revision})`);
      } else if (outcome.state === 'queued') {
        setDecision(null);
        setCountedStock('');
        setCode('');
        onToast('Hors ligne — mouvement mis en file d’attente');
      } else if (outcome.state === 'conflict') {
        setScanConflict({
          current_quantity: outcome.current_quantity,
          current_revision: outcome.current_revision,
          message: outcome.message,
        });
        setScanLocs((prev) =>
          prev.map((l) => (l.id === scanLocId ? { ...l, quantity: outcome.current_quantity, revision: outcome.current_revision } : l)),
        );
        window.dispatchEvent(new Event('atlas-offline-inventory-updated'));
        onToast('Conflit de révision détecté (409) — vérifiez le stock avant de recommencer.');
      }
    } catch (e: any) {
      onToast(e?.message || 'Erreur mouvement stock');
    } finally {
      setBusy(false);
    }
  };

  /** Ajuster le stock: send counted qty to PC for approval (does not change stock until PC approves). */
  const adjustStock = async () => {
    if (!decision?.found) return;
    const proposed = Number(countedStock);
    if (!Number.isFinite(proposed) || proposed < 0) {
      onToast('Saisissez un stock valide (≥ 0)');
      return;
    }
    const current = stockOf(decision.found);
    setBusy(true);
    try {
      await queueOrSend({
        type: 'stock_check',
        title: `Ajuster le stock · ${decision.found.name}`,
        detail: `Scan ${decision.code} · système ${current} → compté ${proposed} · min ${minOf(decision.found)}`,
        barcode: decision.code,
        product_id: decision.found.id,
        meta: {
          offline: decision.offline,
          stock: current,
          proposed_stock: proposed,
          needs_approval: true,
          adjust_stock: true,
        },
      });
      setCode('');
      onToast('Ajustement envoyé au PC pour approbation');
    } catch (e: any) {
      onToast(e.message || 'Erreur ajustement stock');
    } finally {
      setBusy(false);
    }
  };


  const createNow = async () => {
    if (!decision) return;
    if (!np.name.trim() || !np.sku.trim()) {
      onToast('Nom et SKU obligatoires');
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        name: np.name.trim(),
        sku: np.sku.trim().toUpperCase(),
        barcode: np.barcode.trim() || decision.code,
        unit_price: 0,
        price: 0,
        stock_quantity: Number(np.stock) || 0,
        category: 'Épicerie',
      };
      if (np.image_data_url) body.image_data_url = np.image_data_url;
      if (!isOnline()) {
        await enqueueOutboxAndSync({
          type: 'new_product',
          title: `Nouveau produit (offline): ${body.name}`,
          detail: `${body.sku} · ${body.barcode}`,
          barcode: String(body.barcode || ''),
          meta: { create_product_body: body, needs_approval: true, image_data_url: np.image_data_url || undefined },
        });
        onToast('Hors ligne — produit en file pour le PC');
        setDecision(null);
        setAddNow(false);
        setCode('');
        return;
      }
      await queueOrSend({
        type: 'new_product',
        title: `Produit inconnu · ${body.name}`,
        detail: `${body.sku} · stock ${body.stock_quantity} · code ${body.barcode}`,
        barcode: String(body.barcode || ''),
        meta: { needs_approval: true, create_product_body: body, image_data_url: np.image_data_url || undefined },
      });
      setNp({ name: '', sku: '', barcode: '', price: '', stock: '0', image_data_url: '' });
      setCode('');
      onToast('Produit inconnu enregistré — le PC pourra le créer');
    } catch (e: any) {
      onToast(e.message || 'Erreur');
    } finally {
      setBusy(false);
    }
  };

  /** Header « Ajouter un produit » : the same sheet an unknown scan opens, blank. */
  const openAddProduct = () => {
    stopCamera();
    setNp({ name: '', sku: '', barcode: '', price: '', stock: '0', image_data_url: '' });
    setAddNow(true);
    setDecision({ code: '', found: null, offline: !isOnline() });
  };
  const showManualCode = scanFailed || camPermission === 'denied' || camPermission === 'unavailable' || code.trim() !== '';
  const refreshInventoryQueue = async () => {
    const [counts, items] = await Promise.all([countOfflineInventoryOps(), listOfflineInventoryOps()]);
    setScanPendingOps(counts.pending);
    setScanConflictOps(counts.conflicts);
    setScanFailedOps(counts.failed);
    setScanBlockedOps(counts.blocked);
    setScanQueueItems(items);
  };
  const syncInventoryQueueNow = async () => {
    try {
      const result = await replayOfflineInventoryQueue();
      window.dispatchEvent(new Event('atlas-offline-inventory-updated'));
      await refreshInventoryQueue();
      if (result.applied > 0) onToast(`${result.applied} mouvement(s) synchronisé(s)`);
      else if (result.conflicts > 0) onToast('Conflit détecté — vérifiez la quantité serveur avant une nouvelle saisie.');
      else if (result.failed > 0) onToast('Opération en échec — retirez-la ou corrigez ses données.');
      else if (result.blocked > 0) onToast('File bloquée — reconnectez-vous au compte et serveur d’origine.');
    } catch { onToast('Synchronisation indisponible — vos mouvements restent enregistrés.'); }
  };
  const discardQueuedInventoryOp = async (item: QueuedOfflineInventoryOp) => {
    if (item.seq == null) return;
    try {
      await discardOfflineInventoryOp(item.seq);
      await refreshInventoryQueue();
      onToast(item.status === 'conflict' ? 'Conflit retiré — actualisez le stock avant une nouvelle saisie.' : 'Opération retirée de la file.');
    } catch { onToast('Impossible de retirer cette opération.'); }
  };

  return (
    <div>
      <div className="ph-scan-native">
        <div className="ph-scan-head">
          {!isOnline() && <span className="ph-scan-status is-offline" role="status">Hors ligne</span>}
          <button type="button" className="ph-scan-add" disabled={busy} onClick={openAddProduct}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            Ajouter un produit
          </button>
        </div>
        {(outboxN > 0 || scanPendingOps > 0 || scanConflictOps > 0 || scanFailedOps > 0 || scanBlockedOps > 0 || (hubSnap && hubSnap.pending > 0)) && (
          <p className="ph-hub-badge" role="status" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {scanPendingOps > 0 && <span>{scanPendingOps} mouvement(s) en attente</span>}
            {scanConflictOps > 0 && <span className="ph-queue-count is-conflict">{scanConflictOps} conflit(s) à réconcilier</span>}
            {scanFailedOps > 0 && <span className="ph-queue-count is-failed">{scanFailedOps} échec(s) à retirer</span>}
            {scanBlockedOps > 0 && <span className="ph-queue-count is-blocked">{scanBlockedOps} bloquée(s) par le compte/serveur</span>}
            {outboxN > 0 && <span>{outboxN} action(s) hors ligne à synchroniser</span>}
            {hubSnap?.pending > 0 && <span>{hubSnap.pending} en attente sur le PC</span>}
            {hubSnap?.lowStock > 0 && <span>{hubSnap.lowStock} stock bas</span>}
            {outboxN > 0 && isOnline() && (
              <button
                type="button"
                className="ph-chip on"
                style={{ margin: 0, padding: '4px 10px', fontSize: 12 }}
                onClick={() => void (window as any).__atlasFlushOutbox?.()}
              ><TriageRefreshCw size={14} aria-hidden="true" />
                Synchroniser les actions
              </button>
            )}
          </p>
        )}
        {scanQueueItems.length > 0 && (
          <details className="ph-offline-queue">
            <summary>File stock hors ligne · {scanPendingOps} en attente · {scanConflictOps} conflit(s) · {scanFailedOps} échec(s) · {scanBlockedOps} bloquée(s)</summary>
            <p className="ph-offline-queue-help">La reprise respecte l’ordre de la file et s’arrête au premier conflit, échec ou changement d’identité. Réconciliez le stock ou revenez au compte/serveur d’origine avant de poursuivre.</p>
            {(scanPendingOps > 0 || scanBlockedOps > 0) && isOnline() && (
              <button type="button" className="ph-chip on" onClick={() => void syncInventoryQueueNow()}><TriageRefreshCw size={14} aria-hidden="true" />Synchroniser les mouvements</button>
            )}
            <ul>
              {scanQueueItems.slice(0, 12).map((item) => (
                <li key={item.seq ?? item.operation_id} className={`is-${item.status}`}>
                  <div>
                    <strong>{item.product_name || `Produit #${item.product_id}`} · {item.location_name || `Emplacement #${item.location_id}`}</strong>
                    <span>{item.kind === 'count' ? `Comptage ${item.counted_quantity ?? '—'}` : `${item.kind === 'receive' ? '+' : '−'}${item.quantity_delta ?? '—'}`}</span>
                    {item.status === 'conflict' && item.conflict && <small>Serveur : {item.conflict.current_quantity} (révision {item.conflict.current_revision}) — recomptez ou vérifiez avant une nouvelle saisie.</small>}
                    {item.error_message && <small>{item.error_message}</small>}
                  </div>
                  {item.status !== 'pending' && <button type="button" className="ph-chip" onClick={() => void discardQueuedInventoryOp(item)}><TriageTrash2 size={14} aria-hidden="true" />{item.status === 'conflict' ? 'Retirer / recompter' : 'Retirer'}</button>}
                </li>
              ))}
            </ul>
            {scanQueueItems.length > 12 && <small>Affichage des 12 premières opérations.</small>}
          </details>
        )}
        {!scanning && <PhoneKpiStrip items={SCAN_KPIS} label="Indicateurs de stock" />}
        {!scanning && <div className="ph-scan-idle">
          <span className="ph-scan-idle-icon" aria-hidden="true"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="5" width="14" height="14" rx="3" /><path d="m17 10 4-2v8l-4-2z" /></svg></span>
          <h2>Caméra en veille</h2>
          <p>La caméra reste éteinte jusqu’à votre demande. Démarrez-la pour scanner un code-barres ou saisissez le code manuellement.</p>
          <button type="button" className="ph-scan-start theme-toggle" disabled={busy} onClick={startCamera}>Démarrer la caméra</button>
        </div>}

        {camPermission === 'denied' && (
          <div className="ph-perm-banner" role="alert">
            <strong>Caméra bloquée</strong>
            <p>
              Autorisez la caméra pour ce site dans les réglages du navigateur (iPhone : Réglages → Safari → Caméra),
              puis appuyez à nouveau sur Caméra. Sinon saisissez le code ci-dessous.
            </p>
          </div>
        )}
        {camPermission === 'unavailable' && (
          <div className="ph-perm-banner warn" role="status">
            <strong>Caméra indisponible</strong>
            <p>Cet appareil n&apos;expose pas de caméra. Saisissez le code ci-dessous.</p>
          </div>
        )}

        <div className="ph-cam-wrap" style={{ display: scanning ? 'block' : 'none' }} aria-hidden={!scanning}>
          <div ref={readerRef} className="ph-scan-reader ph-h5-reader" id="ph-h5-reader" data-h5-reader="1" />
          {scanning && (
            <>
              <div className="ph-cam-outline" aria-hidden="true">
                <span className="ph-cam-outline-corner tl" />
                <span className="ph-cam-outline-corner tr" />
                <span className="ph-cam-outline-corner bl" />
                <span className="ph-cam-outline-corner br" />
                <div className="ph-cam-outline-bar" />
              </div>
              <p className="ph-cam-hint">Cadre jaune · bonne lumière · ne bougez pas</p>
              <button type="button" className="ph-cam-close" onClick={stopCamera}>Fermer</button>
            </>
          )}
        </div>
        {(showManualCode || scanning) && <div className="ph-scan-controls">
        {showManualCode && <>
        {scanFailed && <p className="ph-scan-failed" role="status">Lecture impossible — saisissez le code-barres ou le SKU.</p>}
        <label htmlFor="phone-scan-code">Code-barres ou SKU</label>
        <div className="ph-scan-row">
          <input
            id="phone-scan-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && resolveCode(code)}
            placeholder="Scannez ou saisissez un code"
            inputMode="text"
          />
          <button type="button" className="theme-toggle" disabled={busy} onClick={() => resolveCode(code)}>Rechercher</button>
        </div>
        </>}
        <div className="ph-phone-actions">
          {scanning && <button type="button" className="theme-toggle" onClick={stopCamera}><TriageCamera size={14} aria-hidden="true" />Arrêter la caméra</button>}
          {scanning && (
            <button
              type="button"
              className="ph-scan-photo"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                   const liveVideo = readerRef.current?.querySelector('video') as HTMLVideoElement | null;
                   const decoded = await captureAndDecode(liveVideo);
                  if (decoded) {
                    setCode(decoded);
                    if (isSafeInventoryCode(decoded)) phoneScanFeedback();
                    stopCamera();
                    await resolveCode(decoded);
                  } else {
                    setScanFailed(true);
                    onToast('Aucun code — rapprochez le code, plus de lumière, ou saisissez-le');
                  }
                } catch (e: any) {
                  onToast(e?.message || 'Échec lecture');
                } finally {
                  setBusy(false);
                }
              }}
            ><TriageCamera size={14} aria-hidden="true" />
              Photo
            </button>
          )}
        </div>
        </div>}
      </div>

      {/* Single modal only: found product → adjust stock (no second popup) */}
      {decision && decision.found && !addNow && (
        <PhoneDialog titleId="phone-stock-dialog-title" onClose={closeDecision}>
            <h3 id="phone-stock-dialog-title">Ajuster le stock</h3>
            <p className="ph-sub" style={{ marginBottom: 12 }}>
              Code <strong>{decision.code}</strong>
              {decision.offline ? ' · mode hors ligne / cache' : ''}
            </p>
            <div className="ph-row-title">{decision.found.name}</div>
            <div className="ph-row-detail" style={{ marginBottom: 12 }}>
              Stock système : <strong>{stockOf(decision.found)}</strong> · min {minOf(decision.found)}
              {!isStockRole() && <> · {priceOf(decision.found)} MAD</>}
            </div>
            {scanLocs.length > 0 && (
              <>
                <div style={{ display: 'flex', gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
                  {([
                    ['count', 'Comptage'],
                    ['receive', 'Réception'],
                    ['issue', 'Sortie'],
                  ] as const).map(([k, label]) => (
                    <button key={k} type="button" className={`ph-chip ${scanOpKind === k ? 'on' : ''}`} onClick={() => { setScanOpKind(k); setScanConflict(null); }}>
                      {label}
                    </button>
                  ))}
                </div>
                <label htmlFor="phone-scan-loc">Emplacement</label>
                <Select
                  id="phone-scan-loc"
                  value={scanLocId}
                  onChange={(e) => setScanLocId(Number(e.target.value))}
                  style={{ width: '100%', height: 42, borderRadius: 10, marginBottom: 8 }}
                >
                  {scanLocs.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} — {l.name}{Number.isFinite(l.quantity) && Number.isInteger(l.revision) ? ` (qté ${l.quantity}, rév. ${l.revision})` : ' (stock/rév. non mis en cache)'}
                    </option>
                  ))}
                </Select>
                {(() => {
                  const selected = scanLocs.find((location) => location.id === scanLocId);
                  return !Number.isFinite(selected?.quantity) || !Number.isInteger(selected?.revision) ? (
                    <p className="ph-offline-queue-help" role="status">Le stock et la révision de cet emplacement ne sont pas en cache. Reconnectez-vous avant d&apos;enregistrer un mouvement.</p>
                  ) : null;
                })()}
              </>
            )}
            <label htmlFor="phone-counted-stock">
              {scanOpKind === 'count' ? 'Quantité comptée en rayon' : scanOpKind === 'receive' ? 'Quantité reçue' : 'Quantité sortie'}
            </label>
            <input
              id="phone-counted-stock"
              value={countedStock}
              onChange={(e) => setCountedStock(e.target.value)}
              inputMode="numeric"
              placeholder={scanOpKind === 'count' ? 'Quantité réelle' : 'Quantité'}
            />
            {scanConflict && (
              <div role="alert" className="ph-sale-error" style={{ marginTop: 8, padding: 8, borderRadius: 8 }}>
                <strong>Conflit de révision (409)</strong> : serveur qté {scanConflict.current_quantity} (rév. {scanConflict.current_revision}). {scanConflict.message}
              </div>
            )}
            <p className="ph-sub" style={{ marginTop: 8, marginBottom: 12 }}>
              Applique sur l’emplacement choisi (ou met en file hors ligne) ; ou proposez un ajustement au PC.
            </p>
            <div className="ph-modal-actions" style={{ flexDirection: 'column' }}>
              {scanLocs.length > 0 && (
                <button
                  type="button"
                  className="ph-cta"
                  style={{ margin: 0 }}
                  disabled={busy || !Number.isFinite(scanLocs.find((location) => location.id === scanLocId)?.quantity) || !Number.isInteger(scanLocs.find((location) => location.id === scanLocId)?.revision)}
                  onClick={submitScanOfflineOp}
                >
                  <CircleCheck size={15} aria-hidden="true" /> {scanOpKind === 'count' ? 'Valider comptage' : scanOpKind === 'receive' ? 'Enregistrer réception' : 'Enregistrer sortie'}
                </button>
              )}
              <button type="button" className="ph-chip" style={{ width: '100%' }} disabled={busy} onClick={adjustStock}>
                <Package size={15} aria-hidden="true" /> Ajuster le stock → PC
              </button>
              {canSell() && (scanLocs.length > 0 ? <RowActionsMenu label="Plus d’actions sur le produit" actions={[{ key: 'quote', label: 'Ajouter au devis', icon: <Plus size={15} />, disabled: busy, onSelect: confirmFound }]} /> :
              <button type="button" className="ph-chip" style={{ width: '100%' }} disabled={busy} onClick={confirmFound}>
                <Plus size={15} aria-hidden="true" /> Ajouter au devis
              </button>)}
              <button type="button" className="ph-chip" style={{ width: '100%' }} onClick={closeDecision}>
                <X size={15} aria-hidden="true" /> Annuler
              </button>
            </div>
        </PhoneDialog>
      )}

      {/* Single modal only: unknown product */}
      {decision && !decision.found && addNow && (
        <PhoneDialog titleId="phone-new-product-dialog-title" onClose={closeDecision}>
            <h3 id="phone-new-product-dialog-title">{decision.code ? 'Produit inconnu' : 'Ajouter un produit'}</h3>
            {(decision.code || decision.offline) && (
              <p className="ph-sub" style={{ marginBottom: 12 }}>
                {decision.code ? <>Code <strong>{decision.code}</strong></> : null}
                {decision.offline ? (decision.code ? ' · hors ligne' : 'Hors ligne') : ''}
              </p>
            )}
            <p className="ph-sub" style={{ marginBottom: 12 }}>
              Donnez-lui un nom. Il sera envoyé au PC pour création / approbation.
            </p>
            <label>Nom</label>
            <input value={np.name} onChange={(e) => setNp({ ...np, name: e.target.value })} placeholder="Nom du produit" />
            <label>Réf. (SKU)</label>
            <input value={np.sku} onChange={(e) => setNp({ ...np, sku: e.target.value })} />
            <label>Code-barres</label>
            <input value={np.barcode} onChange={(e) => setNp({ ...np, barcode: e.target.value })} />
            <label>Stock initial</label>
            <input value={np.stock} onChange={(e) => setNp({ ...np, stock: e.target.value })} inputMode="numeric" />
            <label>Photo (caméra seulement — le PC verra l’image)</label>
            <input
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                if (f.size > 2_500_000) {
                  onToast('Photo trop lourde (max ~2,5 Mo)');
                  return;
                }
                const reader = new FileReader();
                reader.onload = () => {
                  const data = String(reader.result || '');
                  if (data.length > 3_500_000) {
                    onToast('Image trop grande');
                    return;
                  }
                  setNp((s) => ({ ...s, image_data_url: data }));
                  onToast('Photo jointe — le bureau la verra');
                };
                reader.readAsDataURL(f);
              }}
            />
            {np.image_data_url ? (
              <p className="ph-sub" style={{ marginTop: 6 }}>Photo prise ✓ (non affichée ici)</p>
            ) : null}
            <div className="ph-modal-actions" style={{ flexDirection: 'column', gap: 8 }}>
              <button type="button" className="ph-cta" style={{ margin: 0 }} disabled={busy} onClick={createNow}><TriageSend size={14} aria-hidden="true" />
                Envoyer au PC
              </button>
              <button type="button" className="ph-chip" style={{ width: '100%' }} onClick={closeDecision}><SweepX size={14} aria-hidden="true" />
                Annuler
              </button>
            </div>
        </PhoneDialog>
      )}
    </div>
  );
}

export function PhoneProduits({ products, actions, onRefresh, onToast, loading = false, ready = true, error = false, actionsLoading = false, actionsReady = true, actionsError = false }: {
  products: Product[]; actions?: Action[]; onRefresh: (target: 'products' | 'actions') => void; onToast: (m: string) => void;
  loading?: boolean; ready?: boolean; error?: boolean; actionsLoading?: boolean; actionsReady?: boolean; actionsError?: boolean;
}) {
  const [showCreate, setShowCreate] = useState(false);
  const direct = getRole() === 'owner' || getRole() === 'admin';
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'low' | 'requests'>('all');
  const [grid, setGrid] = useState(() => { try { return localStorage.getItem('atlas_phone_products_view') === 'grid'; } catch { return false; } });
  const changeView = (showGrid: boolean) => { setGrid(showGrid); try { localStorage.setItem('atlas_phone_products_view', showGrid ? 'grid' : 'list'); } catch { /* session only */ } };
  const navigate = useNavigate();
  const lowCount = products.filter(phoneStockIsLow).length;
  const requests = (actions || []).filter(a => a.type === 'new_product' && a.status === 'pending');
  const visible = products.filter(p => (filter !== 'low' || phoneStockIsLow(p)) &&
    [p.name, p.sku, p.barcode].some(value => String(value || '').toLowerCase().includes(query.trim().toLowerCase())));
  return <section className="ph-catalogue">
    <label className="ph-catalog-search"><Search size={20} aria-hidden="true" /><span className="sr-only">Rechercher un produit</span><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Nom, SKU ou code-barres" /></label>
    <div className="ph-catalog-actions">
      <button type="button" title={direct ? 'Créer un produit' : 'Demander un produit à l’Admin'} aria-label={direct ? 'Créer un produit' : 'Demander un produit à l’Admin'} onClick={() => setShowCreate(true)}>{direct ? <Plus size={21} /> : <Send size={21} />}</button>
      <button type="button" aria-label="Scanner un code-barres" onClick={() => navigate('/m/scan')}><ScanLine size={21} /></button>
      <button type="button" aria-label="Actualiser le catalogue" disabled={filter === 'requests' ? actionsLoading : loading} onClick={() => onRefresh(filter === 'requests' ? 'actions' : 'products')}><RefreshCw size={20} /></button>
      {filter !== 'requests' && <div className="ph-catalog-view" role="group" aria-label="Affichage des produits"><button type="button" title="Affichage en grille" aria-label="Affichage en grille" aria-pressed={grid} onClick={() => changeView(true)}><Grid2X2 size={20} /></button><button type="button" title="Affichage en liste" aria-label="Affichage en liste" aria-pressed={!grid} onClick={() => changeView(false)}><List size={20} /></button></div>}
    </div>
    <div className="ph-catalog-filters" role="group" aria-label="Filtrer les produits">
      <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>Tous</button>
      <button type="button" aria-pressed={filter === 'low'} onClick={() => setFilter('low')}><span>À réappro.</span> (<bdi dir="ltr">{lowCount}</bdi>)</button>
      <button type="button" aria-pressed={filter === 'requests'} onClick={() => setFilter('requests')}><span>{getRole() === 'owner' || getRole() === 'admin' ? 'À valider' : 'Mes demandes'}</span> (<bdi dir="ltr">{requests.length}</bdi>)</button>
    </div>
    {showCreate && <PhoneProductCreate onClose={() => setShowCreate(false)} onCreated={(createdDirectly) => { setShowCreate(false); onToast(createdDirectly ? 'Produit créé au catalogue' : 'Demande envoyée à l’Admin'); onRefresh(createdDirectly ? 'products' : 'actions'); }} />}
    {filter !== 'requests' && loading && ready && <div className="ph-refresh-status" role="status">Actualisation du catalogue…</div>}
    {filter !== 'requests' && error && <p role="alert" className="ph-catalog-error">Impossible d’actualiser le catalogue. {ready ? 'Les dernières données restent affichées.' : 'Vérifiez la connexion.'} <button type="button" onClick={() => onRefresh('products')}><SweepRefreshCw size={14} aria-hidden="true" />Réessayer</button></p>}
    {filter === 'requests' && actionsLoading && actionsReady && <div className="ph-refresh-status" role="status">Actualisation des demandes…</div>}
    {filter === 'requests' && actionsError && <p role="alert" className="ph-catalog-error">Impossible de charger les demandes. {actionsReady ? 'Les dernières données restent affichées.' : 'Vérifiez la connexion.'} <button type="button" onClick={() => onRefresh('actions')}><SweepRefreshCw size={14} aria-hidden="true" />Réessayer</button></p>}
    {filter === 'requests' && !actionsReady && actionsLoading ? <PhoneSkeleton variant="rows" label="Chargement des demandes" /> : filter === 'requests' && !actionsReady ? null : filter !== 'requests' && !ready && loading ? <PhoneSkeleton variant={grid ? 'catalog-grid' : 'catalog-list'} label="Chargement du catalogue" /> : filter !== 'requests' && !ready ? null : filter === 'requests' ? <div className="ph-catalog-list">{requests.length ? requests.map(a => <div className="ph-catalog-card" key={a.id}><div className="ph-catalog-icon"><Package size={22} /></div><div><strong>{a.title}</strong><p>{a.detail || 'Demande en attente'}</p><small>En attente</small></div></div>) : <div className="ph-empty"><h2>Aucune demande en attente</h2></div>}</div> : <>
      <div className="ph-catalog-summary" aria-live="polite"><span><bdi dir="ltr">{visible.length}</bdi> <span>{visible.length === 1 ? 'résultat' : 'résultats'}</span></span></div>
      <div className={`ph-catalog-list${grid ? ' is-grid' : ''}`}>{visible.map(p => <NavLink className="ph-catalog-card ph-catalog-product" to={`/m/products/${p.id}/historique`} key={p.id}>
        <ProductArtwork url={p.image_url} largeImageProductId={p.image_inline_large ? p.id : undefined} className="ph-catalog-art" />
        <div className="ph-catalog-info"><strong translate="no" dir="auto">{p.name}</strong><p>{p.sku || p.barcode ? <bdi dir="ltr" translate="no">{p.sku || p.barcode}</bdi> : 'Sans référence'}</p><small className={phoneStockIsLow(p) ? 'ph-low' : ''}>{p.track_inventory != null && !Number(p.track_inventory) ? 'Stock non suivi' : <><span>Stock :</span> <bdi dir="ltr">{dualStockLabel(p)}</bdi> · <span>min</span> <bdi dir="ltr">{minOf(p)}</bdi></>}</small></div>
        {canSell() && typeof (p.unit_price ?? p.price) === 'number' && <strong className="ph-catalog-price">{priceOf(p).toLocaleString('fr-FR')} MAD</strong>}
      </NavLink>)}</div>
      {visible.length === 0 && <div className="ph-empty"><h2>Aucun produit</h2><p>Essayez une autre recherche ou actualisez le catalogue.</p></div>}
    </>}
  </section>;
}

function alertDestination(href: unknown) {
    if (typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//')) return null;
    if (/^\/products(?:[/?#]|$)/.test(href)) return '/m/products';
    if (/^\/scan(?:[/?#]|$)/.test(href)) return '/m/scan';
    if (/^\/quick-sale(?:[/?#]|$)/.test(href) && canSell()) return '/m/vente';
    if (/^\/balance(?:[/?#]|$)/.test(href) && canOpenPhoneBalance(getRole())) return '/m/balance';
    if (/^\/employees(?:[/?#]|$)/.test(href) && canOpenPhoneEmployees(getRole())) return '/m/employees';
    return null;
}

function notificationMetadata(action: Action): { target?: string; urgent: boolean; reason: string } {
  let meta: any = {};
  try { meta = action.meta_json ? JSON.parse(action.meta_json) : {}; } catch { /* legacy data */ }
  const targets: Record<string, string> = { admin: 'Administrateurs', owner: 'Propriétaire', secretary: 'Secrétariat & ventes', stock: 'Magasiniers & stock', all: 'Tous les rôles' };
  const key = typeof meta?.target_role === 'string' ? meta.target_role.toLowerCase() : '';
  return { target: Object.prototype.hasOwnProperty.call(targets, key) ? targets[key] : undefined, urgent: String(meta?.priority || '').toLowerCase() === 'urgent' || /^\[URGENT\]/i.test(action.title || ''), reason: typeof meta?.reject_reason === 'string' ? meta.reject_reason : '' };
}

export function PhoneBoîte({ actions, onRefresh, actionsLoading = false, actionsReady = true, actionsError = false }: { actions: Action[]; onRefresh: () => void; actionsLoading?: boolean; actionsReady?: boolean; actionsError?: boolean }) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<'all' | 'pending' | 'done'>('all');
  const [alerts, setAlerts] = useState<any[]>([]); const [alertReady, setAlertReady] = useState(false);
  const [alertError, setAlertError] = useState(false); const [loadingAlerts, setLoadingAlerts] = useState(true);
  const generation = useRef(0);
  const loadAlerts = useCallback(async () => {
    const id = ++generation.current; setLoadingAlerts(true); setAlertError(false);
    try { const result = await api.getAlerts(); if (!Array.isArray(result.data)) throw new Error('invalid alerts'); if (id === generation.current) { setAlerts(result.data); setAlertReady(true); } }
    catch { if (id === generation.current) setAlertError(true); }
    finally { if (id === generation.current) setLoadingAlerts(false); }
  }, []);
  useEffect(() => { void loadAlerts(); return () => { generation.current++; }; }, [loadAlerts]);
  const pending = actions.filter(a => a.status === 'pending').length;
  const list = actions.filter(a => tab === 'all' || (tab === 'pending' ? a.status === 'pending' : a.status === 'done' || a.status === 'cancelled'));

  const refreshAll = () => { onRefresh(); void loadAlerts(); };
  return <div className="ph-notifications">
    <section className="ph-native-card ph-notifications-intro"><div className="ph-notifications-intro-row"><ShieldCheck size={22} aria-hidden="true" /><div><h1>Info Box · {androidRoleLabel(getRole())}</h1><p>{androidScopeSummary(getRole())}</p><small>{alertReady ? `${alerts.length} alerte(s)` : 'Alertes indisponibles'} · {actionsReady ? `${pending} en attente` : 'Demandes indisponibles'}</small></div><span className="ph-native-badge">{getRole() === 'owner' || getRole() === 'admin' ? 'Admin' : 'Rôle'}</span><button type="button" className="ph-native-icon" aria-label="Actualiser les notifications" onClick={refreshAll}><RefreshCw size={20} /></button></div><p className="ph-native-sub">Les demandes affichées proviennent du serveur. Les validations restent disponibles sur le PC.</p></section>
    {(loadingAlerts && !alertReady) ? <PhoneSkeleton variant="rows" label="Chargement des alertes" /> : <>
      {alertError && <div className="ph-sale-error" role="alert">Impossible de charger les alertes. <button type="button" className="ph-native-text" onClick={() => void loadAlerts()}>Réessayer</button></div>}
      {alertReady && <section className="ph-notifications-section"><h2>Alertes {androidRoleLabel(getRole())} ({alerts.length})</h2><p>Alertes accessibles selon vos permissions.</p>{alerts.map((alert, i) => { const dest = alertDestination(alert.href); const content = <><CircleAlert size={20} aria-hidden="true" /><strong>{String(alert.label || 'Alerte')}</strong>{Number(alert.count) > 0 && <span className="ph-native-badge">{alert.count}</span>}{dest && <ChevronRight size={18} aria-hidden="true" />}</>; return dest ? <button type="button" className="ph-native-card ph-alert-row" key={`${alert.kind}-${i}`} onClick={() => navigate(dest)}>{content}</button> : <div className="ph-native-card ph-alert-row" key={`${alert.kind}-${i}`}>{content}</div>; })}{alerts.length === 0 && <div className="ph-native-card ph-notifications-empty"><Bell size={26} /><strong>Aucune alerte</strong><p>Votre flux est à jour.</p></div>}</section>}
    </>}
    <section className="ph-notifications-section"><h2>Demandes &amp; notifications</h2><p>Suivi des demandes disponibles sur ce compte. Validation au PC.</p><div className="ph-native-chips" role="group" aria-label="Filtrer les demandes">{([['all', actionsReady ? `Toutes (${actions.length})` : 'Toutes'], ['pending', actionsReady ? `En attente (${pending})` : 'En attente'], ['done', 'Terminées']] as const).map(([key, label]) => <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>)}</div>
      {actionsLoading && !actionsReady && <PhoneSkeleton variant="rows" label="Chargement des demandes" />}
      {actionsError && <div className="ph-sale-error" role="alert">Impossible de charger les demandes. <button type="button" className="ph-native-text" onClick={onRefresh}>Réessayer</button></div>}
      {actionsReady && list.map(a => { const meta = notificationMetadata(a); return <article className="ph-native-card ph-notification-action" key={a.id}><div className="ph-native-badges"><span className={a.status === 'done' ? 'positive' : a.status === 'cancelled' ? 'danger' : 'warning'}>{a.status === 'pending' ? 'En attente' : a.status === 'done' ? 'Validée ✓' : a.status === 'cancelled' ? 'Refusée' : a.status}</span>{a.status === 'pending' && meta.urgent && <span className="danger">Urgent</span>}{meta.target && <span className="neutral">→ {meta.target}</span>}</div><strong>{a.title || `Demande #${a.id}`}</strong>{a.detail && <p>{a.detail}</p>}<small>{a.type} · {a.created_at?.slice(0, 16)}{a.barcode ? ` · Code : ${a.barcode}` : ''}{a.created_by ? ` · Par ${a.created_by}` : ''}{a.completed_by ? ` · Traité par ${a.completed_by}` : ''}</small>{a.status === 'cancelled' && meta.reason && <p>Refus PC : {meta.reason}</p>}</article>; })}
      {actionsReady && !list.length && <div className="ph-native-card ph-notifications-empty"><IconInbox size={26} /><strong>Aucune demande à afficher</strong><p>Modifiez le filtre ou actualisez.</p></div>}
    </section>
  </div>;
}

const saleMoney = (value: number) => `${value.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MAD`;

export function PhoneVente({ products, ready = true, error = false, onRefresh, onDone, onToast }: {
  products: Product[]; ready?: boolean; error?: boolean; onRefresh?: () => void;
  onDone: (msg?: string) => void | Promise<void>; onToast: (m: string) => void;
}) {
  const navigate = useNavigate();
  const [sel, setSel] = useState<Record<number, number>>(() => loadPhoneCart());
  const [payMode, setPayMode] = useState<'cash' | 'card' | 'credit'>('cash');
  const [client, setClient] = useState('Client de passage'); const [phone, setPhone] = useState(''); const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false); const busyRef = useRef(false); const [confirm, setConfirm] = useState(false);
  const [submitError, setSubmitError] = useState(''); const [sent, setSent] = useState(false); const [q, setQ] = useState('');
  const [showCatalog, setShowCatalog] = useState(false);
  const cart = Object.entries(sel).filter(([, qty]) => Number.isFinite(qty) && qty > 0);
  const lines = cart.flatMap(([id, quantity]) => {
    const product = products.find(p => p.id === Number(id));
    if (!product) return [];
    const unit = priceOf(product);
    return [{ product_id: product.id, product_name: product.name, quantity, unit_price: unit, line_ht: quantity * unit, has_price: product.unit_price != null || product.price != null }];
  });
  const missing = cart.length - lines.length;
  const validPrices = lines.every(line => line.has_price && Number.isFinite(line.unit_price) && line.unit_price >= 0 && Number.isFinite(line.line_ht));
  const total = lines.reduce((sum, line) => sum + line.line_ht, 0);
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);
  const matchingProducts = products.filter(p => !q.trim() || `${p.name || ''} ${p.sku || ''} ${p.barcode || ''}`.toLowerCase().includes(q.trim().toLowerCase()));
  const filtered = matchingProducts.slice(0, 40);
  const changeCart = (update: (cart: Record<number, number>) => Record<number, number>) => setSel(previous => { const next = update(previous); savePhoneCart(next); return next; });
  const add = (id: number) => changeCart(previous => ({ ...previous, [id]: (previous[id] || 0) + 1 }));
  const dec = (id: number) => changeCart(previous => { const next = { ...previous }; if ((next[id] || 0) <= 1) delete next[id]; else next[id]--; return next; });
  const remove = (id: number) => changeCart(previous => { const next = { ...previous }; delete next[id]; return next; });
  const canSend = ready && !error && !missing && validPrices && lines.length > 0 && client.trim().length > 0 && !busy;
  const send = async () => {
    if (!canSend || busyRef.current) return;
    busyRef.current = true; setBusy(true); setSubmitError('');
    const clientName = client.trim();
    const notes = [`Vente rapide téléphone · mode prévu : ${payMode === 'cash' ? 'Espèces' : payMode === 'card' ? 'Carte' : 'Crédit'} · en attente validation PC`, phone.trim() ? `Téléphone : ${phone.trim()}` : '', note.trim() ? `Note : ${note.trim()}` : ''].filter(Boolean).join(' · ');
    try {
      await api.createMobileAction({ type: 'invoice', title: `Vente rapide ${Math.round(total)} MAD`, detail: `${count} article(s) · ${clientName} · ${saleMoney(total)} · ${payMode} · en attente PC`, created_by: getUsername(), source: 'mobile', meta: {
        needs_approval: true, quick_sale: true, pay_mode: payMode, total,
        create_invoice_body: { client_name: clientName, status: 'sent', quick_sale: true, doc_kind: 'quick_sale', tax_exempt: true, notes,
          items: lines.map(i => ({ product_id: i.product_id, product_name: i.product_name, quantity: i.quantity, unit_price: i.unit_price, list_price: i.unit_price, tax_rate: 0 })) },
      } });
    } catch (e) { setSubmitError(e instanceof Error ? e.message : 'Échec de l’envoi au PC.'); setBusy(false); busyRef.current = false; return; }
    setConfirm(false); setSel({}); savePhoneCart({}); setClient('Client de passage'); setPhone(''); setNote(''); setPayMode('cash'); setSent(true); setBusy(false); busyRef.current = false;
    try { await onDone('Demande envoyée au PC. Elle n’est pas encore payée.'); } catch { onToast('Demande envoyée ; actualisation du catalogue impossible.'); }
  };
  return <div className="ph-sale">
    <section className="ph-native-card ph-sale-cart"><div className="ph-native-section-head"><div><h2>Panier</h2>{cart.length > 0 && <p>{cart.length} article(s)</p>}</div>{cart.length > 0 && <button type="button" className="ph-native-text" disabled={busy} onClick={() => changeCart(() => ({}))}>Vider</button>}</div>
      {!ready && <p role="status">Chargement des produits…</p>}
      {error && <p role="alert">Catalogue indisponible. <button type="button" className="ph-native-text" onClick={onRefresh}>Réessayer</button></p>}
      {ready && !cart.length && <div className="ph-sale-empty"><span><ShoppingCart size={27} aria-hidden="true" /></span><strong>Panier vide</strong><p>Ajoutez des produits depuis le catalogue ou en scannant un code-barres.</p><div className="ph-sale-empty-actions"><button type="button" className="ph-native-tonal" onClick={() => setShowCatalog(true)}><TriageEye size={14} aria-hidden="true" />Parcourir les produits</button><button type="button" className="ph-native-tonal" onClick={() => navigate('/m/scan', { state: { returnToSale: true } })}><ScanLine size={17} /> Scanner</button></div></div>}
      {lines.map(line => <div className="ph-sale-line" key={line.product_id}><div className="ph-sale-line-main"><strong>{line.product_name}</strong><small>{line.has_price && Number.isFinite(line.unit_price) ? `${line.quantity} × ${saleMoney(line.unit_price)} = ${saleMoney(line.line_ht)}` : 'Prix indisponible'}</small><div className="ph-sale-quantity"><button type="button" disabled={busy} aria-label={`Diminuer ${line.product_name}`} onClick={() => dec(line.product_id)}><Minus size={17} /></button><span>{line.quantity}</span><button type="button" disabled={busy} aria-label={`Augmenter ${line.product_name}`} onClick={() => add(line.product_id)}><Plus size={17} /></button></div></div><button type="button" className="ph-sale-remove" disabled={busy} aria-label={`Retirer ${line.product_name}`} onClick={() => remove(line.product_id)}><Trash2 size={19} /></button></div>)}
      {ready && missing > 0 && <div role="alert" className="ph-sale-missing">{missing} produit(s) du panier ne sont pas dans le catalogue chargé. Actualisez ou retirez-les avant l’envoi.{cart.filter(([id]) => !products.some(p => p.id === Number(id))).map(([id]) => <button type="button" className="ph-native-text" key={id} onClick={() => remove(Number(id))}>Retirer #{id}</button>)}</div>}
      {ready && !validPrices && <p role="alert">Prix indisponible pour un article. Actualisez le catalogue avant l’envoi.</p>}
      {cart.length > 0 && <div className="ph-sale-add-actions"><button type="button" className="ph-native-tonal ph-sale-add" aria-expanded={showCatalog} onClick={() => setShowCatalog(!showCatalog)}><Plus size={17} /> Ajouter un produit</button><button type="button" className="ph-native-tonal ph-sale-add" onClick={() => navigate('/m/scan', { state: { returnToSale: true } })}><ScanLine size={17} /> Scanner</button></div>}

    </section>
    <section className="ph-native-card ph-sale-fields"><div className="ph-native-section-head"><div><h2>Client du ticket</h2><p>Le nom apparaît sur la demande envoyée au PC.</p></div></div><label>Nom du client *<input value={client} maxLength={120} disabled={busy} onChange={e => setClient(e.target.value)} /></label><label>Téléphone (facultatif)<input type="tel" value={phone} maxLength={40} disabled={busy} onChange={e => setPhone(e.target.value)} /></label></section>
    <section className="ph-native-card ph-sale-fields"><h2>Note interne (facultatif)</h2><label>Note<textarea value={note} maxLength={500} rows={2} disabled={busy} onChange={e => setNote(e.target.value)} /></label></section>
    <details className="ph-native-card ph-sale-payment"><summary>Mode prévu · {payMode === 'cash' ? 'Espèces' : payMode === 'card' ? 'Carte' : 'Crédit'}</summary><p className="ph-native-sub">Indicatif : la validation rapide actuelle sur PC enregistre un paiement en espèces. Aucun paiement n’est enregistré ici.</p><div className="ph-native-chips" role="group" aria-label="Mode de paiement prévu">{([['cash', 'Espèces'], ['card', 'Carte'], ['credit', 'Crédit']] as const).map(([value, label]) => <button type="button" key={value} aria-pressed={payMode === value} onClick={() => setPayMode(value)} disabled={busy}>{label}</button>)}</div></details>
    {submitError && <div className="ph-sale-error" role="alert"><strong>Demande non envoyée</strong><p>{submitError}</p></div>}
    <div className="ph-native-badges"><span>Vente rapide</span><span>Sans TVA</span><span>En attente PC</span></div>
    <section className="ph-sale-total"><div><div><small>TOTAL</small><strong>{saleMoney(total)}</strong></div><span>Sans TVA</span></div><button type="button" className="ph-native-primary" disabled={!canSend} onClick={() => setConfirm(true)}><CreditCard size={18} /> Envoyer au PC</button><p>La demande doit être validée au bureau. Elle n’est pas encore payée.</p></section>
    {showCatalog && <PhoneDialog className="ph-native-dialog ph-sale-picker" titleId="ph-sale-picker-title" onClose={() => { setShowCatalog(false); setQ(''); }}><div className="ph-sale-picker-content"><h2 id="ph-sale-picker-title">Ajouter un produit</h2><p>Choisissez un article du catalogue chargé.</p><div className="ph-sale-catalog"><label><span className="ph-sr-only">Rechercher un produit</span><input value={q} onChange={e => setQ(e.target.value)} placeholder="Nom, SKU ou code-barres" /></label><div className="ph-sale-picker-list">{filtered.map(p => <button type="button" key={p.id} disabled={busy} onClick={() => { add(p.id); setShowCatalog(false); setQ(''); }}><span>{p.name}</span><strong>{(p.unit_price != null || p.price != null) && Number.isFinite(priceOf(p)) ? saleMoney(priceOf(p)) : 'Prix indisponible'}</strong><Plus size={18} /></button>)}{!filtered.length && <p>Aucun produit trouvé.</p>}{matchingProducts.length > filtered.length && <p className="ph-sale-picker-more">Affichage des 40 premiers résultats. Affinez la recherche.</p>}</div></div><div className="ph-native-dialog-actions"><button type="button" onClick={() => { setShowCatalog(false); setQ(''); }}><TriageX size={14} aria-hidden="true" />Fermer</button></div></div></PhoneDialog>}
    {confirm && <PhoneDialog className="ph-native-dialog" titleId="ph-sale-confirm-title" onClose={() => { if (!busy) setConfirm(false); }}><h2 id="ph-sale-confirm-title">Confirmer l’envoi ?</h2><p>Client : {client.trim()}<br />Articles : {cart.length} · Total : {saleMoney(total)}</p><p>Cette demande sera envoyée au PC ; aucun paiement n’est enregistré maintenant. La validation rapide au PC enregistre un paiement en espèces.</p>{submitError && <p role="alert">{submitError}</p>}<div className="ph-native-dialog-actions"><button type="button" disabled={busy} onClick={() => setConfirm(false)}><SweepX size={14} aria-hidden="true" />Annuler</button><button type="button" disabled={busy || !canSend} onClick={() => void send()}>{busy ? 'Envoi…' : 'Envoyer'}</button></div></PhoneDialog>}
    {sent && <PhoneDialog className="ph-native-dialog" titleId="ph-sale-sent-title" onClose={() => setSent(false)}><h2 id="ph-sale-sent-title"><CircleCheck size={21} /> Demande envoyée</h2><p>La vente attend la validation au PC et n’est pas encore payée.</p><div className="ph-native-dialog-actions"><button type="button" onClick={() => setSent(false)}>Nouveau panier</button></div></PhoneDialog>}
  </div>;
}

function newPhoneAgentThreadId() {
  return `mobile-${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`}`;
}

function AgentMark() {
  return <span className="ph-agent-avatar" aria-hidden="true"><svg width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.1">{Array.from({ length: 16 }, (_, index) => index).filter(index => index !== 4).map(index => <line key={index} x1="10" y1="4" x2="10" y2=".8" transform={`rotate(${index * 22.5} 10 10)`} />)}<line x1="10" y1="10" x2="19.6" y2="10" /></svg></span>;
}

function PhonePageFrame({ agent, disabled, children }: { agent: boolean; disabled: boolean; children: ReactNode }) {
  // A transformed route wrapper can become the containing block for a fixed chat
  // and clip it to the zero-height phone main. Do not animate that wrapper here.
  return agent ? <>{children}</> : <PageTransition disabled={disabled}>{children}</PageTransition>;
}

type PhoneAgentProps = { onNavigate?: (path: string) => void; onBack?: () => void; onTheme?: (theme: 'light' | 'dark' | 'system') => void; onProductCreated?: (direct: boolean) => void };
type PhoneAgentStorage = 'r2' | 'supabase' | 'supabase-preview';

/** Never load local conversations until the server identifies its storage mode. */
export function PhoneAgentMobile(props: PhoneAgentProps = {}) {
  const [mode, setMode] = useState<PhoneAgentStorage | null>(null);
  const [receiptsPreview, setReceiptsPreview] = useState(false);
  const [failure, setFailure] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setFailure(false);
    api.assistStatus().then(result => {
      if (cancelled) return;
      if (!result?.data || typeof result.data.configured !== 'boolean') { setFailure(true); return; }
      const capability = result.data.agent_history;
      setReceiptsPreview(capability?.storage === 'supabase-preview' && capability.operation_receipts === 'preview-v1');
      // Older Workers omit the field and use the legacy protocol.
      if (capability === undefined) { setMode('r2'); return; }
      if (capability === null) { setFailure(true); return; }
      if (capability.storage === 'r2' && capability.require_expected_version === false) setMode('r2');
      else if ((capability.storage === 'supabase' || capability.storage === 'supabase-preview') && capability.require_expected_version === true && capability.version_type === 'string') setMode(capability.storage);
      else setFailure(true);
    }).catch(() => { if (!cancelled) setFailure(true); });
    return () => { cancelled = true; };
  }, [attempt]);
  if (!mode) return <div className="ph-agent-shell" role="status">{failure ? <><p>Stockage de l’Agent indisponible. Les conversations locales restent sur cet appareil.</p><button type="button" onClick={() => setAttempt(n => n + 1)}>Réessayer</button></> : <p>Chargement de l’Agent…</p>}</div>;
  return <PhoneAgentMobileReady {...props} storageMode={mode} receiptsPreview={receiptsPreview} />;
}

function PhoneAgentMobileReady({ onNavigate, onBack, onTheme, onProductCreated, storageMode, receiptsPreview }: PhoneAgentProps & { storageMode: PhoneAgentStorage; receiptsPreview: boolean }) {
  type Msg = { role: 'user' | 'assistant'; text: string };
  // Never display the old unscoped local conversation for a different account.
  const storageKey = useMemo(() => {
    try {
      const username = localStorage.getItem('stock_auth_user');
      if (!username) return null;
      const demo = demoAgentPrefix(getToken());
      if (demo) return `${demo}mobile:${storageMode}`;
      return `atlas-agent-mobile-msgs-v2:${encodeURIComponent(getBase() || window.location.origin)}:${encodeURIComponent(username)}${storageMode === 'r2' ? '' : `:${storageMode}`}`;
    } catch { return null; }
  }, [storageMode]);
  const identityAtMount = useRef({ user: getUsername(), base: getBase(), token: getToken() });
  const [identityInvalid, setIdentityInvalid] = useState(false);
  const identityInvalidRef = useRef(false);
  const identityMatches = () => !identityInvalidRef.current && identityAtMount.current.user === getUsername() && identityAtMount.current.base === getBase() && identityAtMount.current.token === getToken();
  const invalidateIdentity = () => { identityInvalidRef.current = true; setPartialReply(''); partialReplyRef.current = ''; setMsgs([]); setPendingReply({ kind: 'none' }); setInput(''); setIdentityInvalid(true); setQuickNotice('Le compte ou le serveur a changé. Fermez puis rouvrez l’Agent.'); };
  // Hide all mounted account data on an observed identity change, including
  // history dialogs and unsaved replies. Keep local recovery records intact.
  useEffect(() => {
    const verify = () => { if (!identityMatches()) { identityInvalidRef.current = true; setIdentityInvalid(true); } };
    window.addEventListener('storage', verify);
    window.addEventListener('atlas-profile-changed', verify);
    window.addEventListener('focus', verify);
    document.addEventListener('visibilitychange', verify);
    verify();
    return () => {
      window.removeEventListener('storage', verify);
      window.removeEventListener('atlas-profile-changed', verify);
      window.removeEventListener('focus', verify);
      document.removeEventListener('visibilitychange', verify);
    };
  }, []);
  const pendingKey = storageMode !== 'r2' && storageKey ? `${storageKey}:pending-reply` : null;
  const prepareKey = storageMode !== 'r2' && storageKey ? `${storageKey}:pending-prepare` : null;
  const [preparePending, setPreparePending] = useState(() => { try { return !!(prepareKey && localStorage.getItem(prepareKey)); } catch { return true; } });
  const [pendingReply, setPendingReply] = useState<PendingRead>(() => pendingKey ? readPendingPhoneReply(localStorage, pendingKey, storageMode) : { kind: 'none' });
  const [threadId, setThreadId] = useState(() => {
    if (pendingReply.kind === 'pending') return pendingReply.record.threadId;
    try {
      const raw = storageKey && localStorage.getItem(storageKey);
      const saved = raw ? JSON.parse(raw) : null;
      if (typeof saved?.threadId === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(saved.threadId) && saved.threadId !== '.' && saved.threadId !== '..') return saved.threadId;
    } catch { /* create a new thread */ }
    return newPhoneAgentThreadId();
  });
  const [msgs, setMsgs] = useState<Msg[]>(() => {
    if (pendingReply.kind === 'pending') return [...pendingReply.record.prepared.messages, { role: 'assistant', text: pendingReply.record.reply }];
    try {
      const raw = storageKey && localStorage.getItem(storageKey);
      if (raw) {
        const saved = JSON.parse(raw);
        const p = Array.isArray(saved) ? saved : saved?.messages;
        if (Array.isArray(p)) {
          const valid = p.filter((m): m is Msg => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string');
          if (valid.length === 1 && valid[0].role === 'assistant' && ['Bonjour — je suis Atlas Agent (mobile). Posez une question sur le stock, les produits ou les actions terrain.', 'Bonjour, comment puis-je vous aider ?'].includes(valid[0].text)) return [];
          if (valid.length) return storageMode === 'r2' ? valid.slice(-40) : valid;
        }
      }
    } catch { /* */ }
    return [];
  });
  type SavedThread = { threadId: string; messages: Msg[] };
  const historyKey = storageKey ? `${storageKey}:history` : null;
  const [history, setHistory] = useState<SavedThread[]>(() => {
    try { const value = historyKey && JSON.parse(localStorage.getItem(historyKey) || '[]'); return Array.isArray(value) ? value.filter(t => typeof t?.threadId === 'string' && Array.isArray(t.messages)).map(t => ({ threadId: t.threadId, messages: t.messages.filter((m: Msg) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.text === 'string').slice(storageMode === 'r2' ? -40 : 0) })) : []; } catch { return []; }
  });
  const [dialog, setDialog] = useState<'history' | 'quota' | 'activity' | 'language' | 'unlock' | 'photo' | null>(null);
  const [serverHistory, setServerHistory] = useState<{ id: string; title: string }[] | null>(null);
  const [serverHistoryState, setServerHistoryState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [serverDetail, setServerDetail] = useState<{ id: string; title: string; messages: Msg[]; resumable: boolean } | null>(null);
  const [serverDetailLoading, setServerDetailLoading] = useState(false);
  const historyRequest = useRef(0);
  useEffect(() => {
    if (dialog !== 'history' || storageMode === 'r2') return;
    if (!identityMatches() || identityInvalid) { invalidateIdentity(); return; }
    const request = ++historyRequest.current;
    const token = getToken(), user = getUsername(), base = getBase();
    const same = () => request === historyRequest.current && token === getToken() && user === getUsername() && base === getBase() && identityMatches();
    setServerHistory(null); setServerDetail(null); setServerDetailLoading(false); setServerHistoryState('loading');
    void api.listAgentThreads().then(result => {
      if (!same()) return;
      if (result?.meta?.storage !== storageMode || !Array.isArray(result.data) || result.data.some(t => !t || typeof t.id !== 'string' || typeof t.title !== 'string')) throw new Error('invalid history');
      setServerHistory(result.data.map(t => ({ id: t.id, title: t.title }))); setServerHistoryState('ready');
    }).catch(() => { if (same()) setServerHistoryState('error'); });
    return () => { historyRequest.current++; };
  }, [dialog, storageMode]);
  const viewServerThread = async (thread: { id: string; title: string }) => {
    if (!identityMatches() || identityInvalid) { invalidateIdentity(); return; }
    const request = ++historyRequest.current;
    const token = getToken(), user = getUsername(), base = getBase();
    const same = () => request === historyRequest.current && token === getToken() && user === getUsername() && base === getBase() && identityMatches();
    setServerDetailLoading(true); setServerDetail(null);
    try {
      const result = await api.getAgentThread(thread.id);
      if (!same()) return;
      if (result.meta?.storage !== storageMode || result.meta?.empty || !Array.isArray(result.data?.messages)) throw new Error('invalid conversation');
      const messages = result.data.messages.filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string').map((m: any) => ({ role: m.role as Msg['role'], text: m.text }));
      let resumable = typeof result.meta.version === 'string' && !!result.meta.version;
      try { strictMessages(result.data.messages); } catch { resumable = false; }
      setServerDetail({ id: thread.id, title: thread.title, messages, resumable });
    } catch { if (same()) setQuickNotice('Lecture de la conversation serveur impossible.'); }
    finally { if (same()) setServerDetailLoading(false); }
  };
  const [deleteHistoryId, setDeleteHistoryId] = useState<string | null>(null);
  const [deletingHistory, setDeletingHistory] = useState(false);
  const deletingHistoryRef = useRef(false);
  const [showCreate, setShowCreate] = useState(false);
  const [policy, setPolicy] = useState<Awaited<ReturnType<typeof api.getAgentPolicy>>['data'] | null>(null);
  const [policyStatus, setPolicyStatus] = useState('');
  const [contextActions, setContextActions] = useState<{ title: string; detail: string }[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [partialReply, setPartialReply] = useState('');
  const partialReplyRef = useRef('');
  const [demoAiReset, setDemoAiReset] = useState(0);
  useEffect(() => {
    if (!demoAiReset) return;
    const timer = window.setTimeout(() => setDemoAiReset(0), Math.max(0, demoAiReset - Date.now()));
    return () => window.clearTimeout(timer);
  }, [demoAiReset]);
  const [showLatest, setShowLatest] = useState(false); const [quickNotice, setQuickNotice] = useState(''); const [copyNotice, setCopyNotice] = useState('');
  const shellRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const followMessages = useRef(true);
  const sending = useRef(false);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const dockRef = useRef<HTMLElement>(null);
  const dockFocusAfterChange = useRef(false);
  const dockScroll = useRef({ last: 0, distance: 0, expandedUntil: 0 });

  useEffect(() => {
    if (!dockFocusAfterChange.current) return;
    dockFocusAfterChange.current = false;
    dockRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [dockCollapsed]);

  const onConversationScroll = (el: HTMLDivElement) => {
    followMessages.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    setShowLatest(!followMessages.current);
    const state = dockScroll.current;
    const delta = el.scrollTop - state.last;
    state.last = el.scrollTop;
    if (el.dataset.phoneProgrammaticScroll === 'true' || Date.now() < state.expandedUntil) { state.distance = 0; return; }
    if ((delta > 0 && state.distance < 0) || (delta < 0 && state.distance > 0)) state.distance = 0;
    state.distance += delta;
    if (el.scrollTop <= 10 || state.distance <= -48) {
      state.distance = 0;
      if (dockCollapsed) {
        dockFocusAfterChange.current = !!dockRef.current?.contains(document.activeElement);
        setDockCollapsed(false);
      }
    } else if (state.distance >= 48 && el.scrollTop > 60 && !dockCollapsed) {
      state.distance = 0;
      dockFocusAfterChange.current = !!dockRef.current?.contains(document.activeElement);
      setDockCollapsed(true);
    }
  };
  const expandAgentDock = () => {
    dockFocusAfterChange.current = !!dockRef.current?.contains(document.activeElement);
    dockScroll.current.distance = 0;
    dockScroll.current.expandedUntil = Date.now() + 400;
    setDockCollapsed(false);
  };

  useEffect(() => {
    try {
      if (storageKey && identityMatches() && !identityInvalid && pendingReply.kind === 'none') localStorage.setItem(storageKey, JSON.stringify({ threadId, messages: storageMode === 'r2' ? msgs.slice(-40) : msgs }));
    } catch { /* conversation remains available for this session */ }
  }, [msgs, storageKey, storageMode, threadId, pendingReply.kind, identityInvalid]);

  useEffect(() => {
    const el = listRef.current;
    if (el && (msgs.length || partialReply) && followMessages.current) {
      const frame = requestAnimationFrame(() => { el.dataset.phoneProgrammaticScroll = 'true'; el.scrollTop = el.scrollHeight; window.setTimeout(() => { delete el.dataset.phoneProgrammaticScroll; }, 150); });
      return () => cancelAnimationFrame(frame);
    }
  }, [msgs, busy, partialReply]);

  useEffect(() => {
    const viewport = window.visualViewport; const shell = shellRef.current;
    if (!viewport || !shell) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        shell.style.setProperty('--ph-agent-keyboard-inset', `${keyboardInset(window.innerHeight, viewport.height, viewport.offsetTop, viewport.scale)}px`);
        shell.style.setProperty('--ph-agent-visible-height', `${viewport.height}px`);
      });
    };
    update(); viewport.addEventListener('resize', update); viewport.addEventListener('scroll', update); window.addEventListener('resize', update);
    return () => { cancelAnimationFrame(frame); viewport.removeEventListener('resize', update); viewport.removeEventListener('scroll', update); window.removeEventListener('resize', update); };
  }, []);

  // Archive only on explicit navigation; preserve the current cache format for existing users.
  const archiveCurrent = () => {
    if (deletingHistoryRef.current) return false;
    if (!identityMatches() || identityInvalid) { invalidateIdentity(); return false; }
    if (!msgs.length) return true;
    const next = [{ threadId, messages: storageMode === 'r2' ? msgs.slice(-40) : msgs }, ...history.filter(t => t.threadId !== threadId)];
    if (historyKey) {
      try { localStorage.setItem(historyKey, JSON.stringify(next)); }
      catch { setQuickNotice('Impossible de conserver cette discussion sur cet appareil.'); return false; }
    }
    setHistory(next); return true;
  };
  const resumeServerThread = () => {
    if (!identityMatches() || identityInvalid) { invalidateIdentity(); return; }
    if (!serverDetail?.resumable || !storageKey || !pendingKey || !prepareKey || busy || deletingHistoryRef.current || partialReplyRef.current || preparePending || pendingReply.kind !== 'none') return;
    if (input.trim()) { setQuickNotice('Conservez ou effacez votre brouillon avant de changer de discussion.'); return; }
    try {
      if (readPendingPhoneReply(localStorage, pendingKey, storageMode).kind !== 'none' || localStorage.getItem(prepareKey) !== null) throw new Error('Une sauvegarde locale attend une vérification.');
      const cached = history.find(item => item.threadId === serverDetail.id);
      if ((cached && JSON.stringify(cached.messages) !== JSON.stringify(serverDetail.messages)) || (threadId === serverDetail.id && JSON.stringify(msgs) !== JSON.stringify(serverDetail.messages))) throw new Error('Une copie locale différente existe. Conservez-la avant de continuer.');
      if (!archiveCurrent()) return;
      const encoded = JSON.stringify({ threadId: serverDetail.id, messages: serverDetail.messages });
      localStorage.setItem(storageKey, encoded);
      if (localStorage.getItem(storageKey) !== encoded) throw new Error('Copie locale non confirmée.');
      setThreadId(serverDetail.id); setMsgs(serverDetail.messages); setInput(''); setShowLatest(false); followMessages.current = true;
      setDialog(null); setQuickNotice('Conversation ouverte. La version serveur sera vérifiée avant chaque envoi.');
    } catch (error) { setQuickNotice(error instanceof Error ? error.message : 'Impossible d’ouvrir cette conversation.'); }
  };
  const newConversation = () => {
    if (!identityMatches() || identityInvalid) { invalidateIdentity(); return; }
    if (partialReplyRef.current || preparePending || pendingReply.kind !== 'none' || !archiveCurrent()) return;
    followMessages.current = true; setThreadId(newPhoneAgentThreadId()); setMsgs([]); setInput(''); setShowLatest(false); setQuickNotice('');
  };
  const deleteSavedConversation = async (id: string) => {
    if (deletingHistoryRef.current || busy || id === threadId || !identityMatches() || identityInvalid) return;
    deletingHistoryRef.current = true;
    const deleteToken = getToken();
    setDeletingHistory(true); setQuickNotice('');
    try {
      const result = await api.deleteAgentThread(id);
      if (result?.success !== true) throw new Error('not acknowledged');
      if (!identityMatches() || getToken() !== deleteToken) { invalidateIdentity(); return; }
      const next = history.filter(t => t.threadId !== id);
      if (historyKey) {
        try { localStorage.setItem(historyKey, JSON.stringify(next)); }
        catch { setQuickNotice('Conversation supprimée du serveur, mais la copie locale ne peut pas être effacée.'); setDeleteHistoryId(null); return; }
      }
      setHistory(next); setDeleteHistoryId(null); setQuickNotice('Conversation supprimée.');
    } catch { setQuickNotice('Suppression impossible. La conversation reste enregistrée ; réessayez.'); }
    finally { deletingHistoryRef.current = false; setDeletingHistory(false); }
  };
  const refreshContext = async () => {
    setRefreshing(true); setQuickNotice('Actualisation du contexte…');
    const results = await Promise.allSettled([api.assistStatus(), api.getAgentPolicy(), api.assistNextActions()]);
    if (results[1].status === 'fulfilled') setPolicy(results[1].value.data);
    if (results[2].status === 'fulfilled' && (getRole() === 'owner' || getRole() === 'admin')) {
      const items = results[2].value.data?.items;
      setContextActions(Array.isArray(items) ? items.filter(item => typeof item.title === 'string' && item.title.trim()).slice(0, 4) : []);
    }
    const ok = results.filter(r => r.status === 'fulfilled').length;
    setQuickNotice(ok === results.length ? 'Contexte actualisé.' : ok ? 'Contexte partiellement actualisé. Vérifiez la connexion.' : 'Actualisation indisponible. Vérifiez la connexion.');
    setRefreshing(false);
  };
  const openQuota = async () => {
    setDialog('quota'); setPolicyStatus('Chargement…');
    try { const result = await api.getAgentPolicy(); setPolicy(result.data); setPolicyStatus(''); }
    catch { setPolicy(null); setPolicyStatus('Quota indisponible. Vérifiez la connexion.'); }
  };

  const send = async (prompt?: string) => {
    if (!identityMatches()) { invalidateIdentity(); return; }
    if (identityInvalid) return;
    const text = (prompt ?? input).trim();
    if (!text || sending.current || partialReplyRef.current || preparePending || pendingReply.kind !== 'none' || (demoAiReset && Date.now() < demoAiReset)) return;
    sending.current = true;
    const sendUser = getUsername(), sendToken = getToken(), sendBase = getBase();
    const sameSession = () => identityMatches() && sendUser === getUsername() && sendToken === getToken() && sendBase === getBase();
    const safeClient = guardPhoneAgentClient(api, sameSession);
    setBusy(true); setQuickNotice('');
    let prepared: Awaited<ReturnType<typeof preparePhonePreviewTurn>> = null;
    let posted = false;
    try {
      if (storageMode !== 'r2') {
        if (!pendingKey) throw new Error('Stockage local indisponible. Impossible de sécuriser la réponse.');
        // Another tab may have created a recovery record since this view mounted.
        // This is a best-effort check, not an atomic cross-tab lock.
        const existing = readPendingPhoneReply(localStorage, pendingKey, storageMode);
        if (existing.kind !== 'none') {
          setPendingReply(existing);
          if (existing.kind === 'pending') {
            setThreadId(existing.record.threadId);
            setMsgs([...existing.record.prepared.messages, { role: 'assistant', text: existing.record.reply }]);
          }
          throw new Error('Une sauvegarde locale doit être vérifiée avant tout nouvel envoi.');
        }
        if (!prepareKey || localStorage.getItem(prepareKey) !== null) { setPreparePending(true); throw new Error('Une préparation précédente doit être vérifiée.'); }
        let intentSerialized = '';
        const operationId = receiptsPreview ? Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('') : undefined;
        prepared = await preparePhonePreviewTurn(safeClient, threadId, msgs, text, intent => {
          if (!sameSession() || !identityMatches() || localStorage.getItem(prepareKey) !== null) throw new Error('Une préparation précédente doit être vérifiée.');
          intentSerialized = JSON.stringify(intent);
          localStorage.setItem(prepareKey, intentSerialized);
          if (localStorage.getItem(prepareKey) !== intentSerialized) throw new Error('Copie locale non confirmée.');
          setPreparePending(true);
        }, operationId);
        if (intentSerialized) {
          if (!prepared || prepared.storage !== storageMode) throw new Error('Mode de stockage non confirmé.');
          if (!sameSession() || !identityMatches() || localStorage.getItem(prepareKey) !== intentSerialized) throw new Error('La préparation locale a changé.');
          if (!storageKey) throw new Error('Cache local indisponible.');
          const confirmedCache = JSON.stringify({ threadId, messages: prepared.messages });
          localStorage.setItem(storageKey, confirmedCache);
          if (localStorage.getItem(storageKey) !== confirmedCache) throw new Error('Cache local non confirmé.');
          localStorage.removeItem(prepareKey);
          setPreparePending(false);
        }
        // A mode change or ambiguous response must never fall through to chat.
        if (!prepared || prepared.storage !== storageMode || !sameSession()) throw new Error('La session ou le mode de stockage a changé. Rouvrez l’Agent.');
      }
      followMessages.current = true; setShowLatest(false);
      if (inputRef.current) inputRef.current.style.height = '';
      setInput('');
      setMsgs((m) => [...m, { role: 'user', text }]);
      posted = true;
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Casablanca';
      const res = await api.assistChat(text, { task: 'mobile_field', timezone, thread_id: threadId,
        onAgentEvent: (event, data) => {
          if (!sameSession() || !identityMatches()) return;
          if (event === 'token' && typeof data?.t === 'string' && data.t) {
            partialReplyRef.current += data.t;
            setPartialReply(partialReplyRef.current);
          }
        },
      });
      if (!sameSession() || !identityMatches()) { invalidateIdentity(); return; }
      const reply = res.data?.reply;
      if (typeof reply !== 'string' || !reply.trim()) throw new Error('Aucune réponse reçue. Réessayez.');
      partialReplyRef.current = ''; setPartialReply('');
      setMsgs((m) => [...m, { role: 'assistant', text: reply }]);
      if (prepared) {
        const operationId = receiptsPreview ? Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('') : undefined;
        const record = { threadId, prepared, reply, ...(operationId ? { operationId } : {}) };
        let serialized = '';
        try {
          if (!pendingKey || !sameSession() || !identityMatches()) throw new Error('Local storage or session unavailable');
          serialized = savePendingPhoneReply(localStorage, pendingKey, record);
          setPendingReply({ kind: 'pending', record, serialized });
        } catch {
          // Keep the reply in memory and fail closed rather than overwrite a
          // pre-existing recovery record or pretend it is durable.
          setPendingReply({ kind: 'invalid' });
          setQuickNotice('Sauvegarde locale indisponible ou déjà occupée. Copiez la réponse et conservez cette fenêtre.');
          return;
        }
        try {
          if (!sameSession()) throw new Error('session changed');
          await finishPhonePreviewTurn(safeClient, threadId, prepared, reply, operationId);
          if (!sameSession()) throw new Error('session changed');
          if (!clearPendingPhoneReply(localStorage, pendingKey!, serialized)) throw new Error('record changed');
          setPendingReply({ kind: 'none' });
        } catch { setQuickNotice('Réponse reçue mais sauvegarde serveur non confirmée. Réessayez la sauvegarde sans renvoyer la question.'); }
      }
    } catch (e: any) {
      if (!sameSession() || !identityMatches()) { invalidateIdentity(); return; }
      if (e?.code === 'DEMO_AI_QUOTA') {
        const reset = Date.parse(e?.body?.resets_at || '');
        setDemoAiReset(Number.isFinite(reset) && reset > Date.now() ? reset : Date.now() + 60_000);
      }
      if (partialReplyRef.current) {
        setQuickNotice('Flux interrompu : réponse partielle non confirmée, conservée uniquement dans cette fenêtre. Copiez-la avant de la fermer.');
      } else if (storageMode !== 'r2') {
        setQuickNotice(e?.message || 'Synchronisation impossible. Réessayez après vérification.');
      } else if (posted) {
        setMsgs((m) => [...m, { role: 'assistant', text: e?.message || 'Impossible de joindre l’assistant. Vérifiez la connexion ou la config API.' }]);
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const checkInterruptedPrepare = async () => {
    if (!identityMatches() || identityInvalid) { invalidateIdentity(); return; }
    if (!prepareKey || busy) return;
    const user = getUsername(), token = getToken(), base = getBase();
    const same = () => user === getUsername() && token === getToken() && base === getBase() && identityMatches();
    setBusy(true);
    try {
      const raw = localStorage.getItem(prepareKey); if (!raw) throw new Error('Préparation locale introuvable.');
      const intent = JSON.parse(raw);
      if (!intent || intent.storage !== storageMode || typeof intent.threadId !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(intent.threadId) || !(intent.version === null || (typeof intent.version === 'string' && intent.version.length > 0))) throw new Error('Préparation locale invalide.');
      if (intent.operation_id !== undefined && (!receiptsPreview || typeof intent.operation_id !== 'string' || !/^[a-f0-9]{32}$/.test(intent.operation_id))) throw new Error('Reçu non disponible pour cette préparation.');
      let receipt: Awaited<ReturnType<typeof api.getAgentWriteReceipt>>['data'] | null = null;
      if (intent.operation_id) {
        try { if (!same()) throw new Error('La session a changé.'); receipt = (await api.getAgentWriteReceipt(intent.threadId, intent.operation_id)).data; }
        catch (error: any) { if (error?.code !== 'AGENT_RECEIPT_NOT_FOUND') throw error; }
      }
      const remote = await guardPhoneAgentClient(api, same).getAgentThread(intent.threadId);
      if (receipt) {
        if (!same() || receipt.storage !== storageMode || receipt.operation_id !== intent.operation_id || !receipt.version || receipt.current_version !== receipt.version || remote.meta?.storage !== storageMode || remote.meta.version !== receipt.version) throw new Error('Conversation modifiée après la préparation ; copie locale conservée.');
        const messages = strictMessages(remote.data?.messages);
        if (!storageKey || localStorage.getItem(prepareKey) !== raw) throw new Error('La copie locale a changé.');
        const cached = JSON.stringify({ threadId: intent.threadId, messages });
        localStorage.setItem(storageKey, cached);
        if (localStorage.getItem(storageKey) !== cached || !same() || localStorage.getItem(prepareKey) !== raw) throw new Error('Copie locale non confirmée.');
        localStorage.removeItem(prepareKey); setThreadId(intent.threadId); setMsgs(messages); setInput(''); setPreparePending(false);
        setQuickNotice('Question sauvegardée confirmée par reçu. La réponse de l’Agent n’a pas été demandée.');
        return;
      }
      // A read that still shows the old version does not fence an earlier
      // request that might commit later. Keep the marker until a receipt exists.
      throw new Error('Aucun reçu confirmé : la requête peut encore être en cours. Aucune écriture automatique ; conservez cette copie et réessayez.');
    } catch (error) { setQuickNotice(error instanceof Error ? error.message : 'Vérification indisponible.'); }
    finally { setBusy(false); }
  };

  const preservePendingAndStartNew = () => {
    if (!identityMatches() || identityInvalid) { invalidateIdentity(); return; }
    if (busy || deletingHistoryRef.current || pendingReply.kind !== 'pending' || !pendingKey || !historyKey) return;
    const pending = pendingReply;
    const copy = { threadId: pending.record.threadId, messages: [...pending.record.prepared.messages, { role: 'assistant' as const, text: pending.record.reply }] };
    const next = [copy, ...history.filter(item => item.threadId !== copy.threadId)];
    try {
      const encoded = JSON.stringify(next);
      localStorage.setItem(historyKey, encoded);
      if (localStorage.getItem(historyKey) !== encoded || !clearPendingPhoneReply(localStorage, pendingKey, pending.serialized)) throw new Error('unconfirmed local copy');
      setHistory(next); setPendingReply({ kind: 'none' }); setThreadId(newPhoneAgentThreadId()); setMsgs([]); setInput('');
      setQuickNotice('Copie locale conservée, sans confirmation de sauvegarde serveur.');
    } catch { setQuickNotice('Impossible de confirmer la copie locale. La réponse reste en attente.'); }
  };

  const recoverReply = async () => {
    if (!identityMatches()) { invalidateIdentity(); return; }
    if (identityInvalid) return;
    if (pendingReply.kind !== 'pending' || busy || !pendingKey || pendingReply.record.threadId !== threadId) return;
    const pending = pendingReply; const user = getUsername(), token = getToken(), base = getBase();
    setBusy(true); setQuickNotice('');
    try {
      const same = () => user === getUsername() && token === getToken() && base === getBase() && identityMatches();
      const safeClient = guardPhoneAgentClient(api, same);
      const operationId = pending.record.operationId;
      if (operationId && !receiptsPreview) throw new Error('Le service de reçus est indisponible. Conservez la copie locale.');
      let receipt: Awaited<ReturnType<typeof api.getAgentWriteReceipt>>['data'] | null = null;
      if (operationId) {
        try { if (!same()) throw new Error('La session a changé.'); receipt = (await api.getAgentWriteReceipt(threadId, operationId)).data; }
        catch (error: any) { if (error?.code !== 'AGENT_RECEIPT_NOT_FOUND') throw error; }
      }
      if (receipt) {
        const remote = await safeClient.getAgentThread(threadId);
        const expected = [...pending.record.prepared.messages, { role: 'assistant', text: pending.record.reply }];
        if (!same() || receipt.operation_id !== operationId || receipt.storage !== storageMode || !receipt.version || receipt.current_version !== receipt.version || remote.meta?.storage !== storageMode || remote.meta.version !== receipt.version || JSON.stringify(strictMessages(remote.data?.messages)) !== JSON.stringify(expected)) throw new Error('Conversation modifiée ailleurs : copie locale conservée.');
      } else {
        await reconcilePhoneReply(safeClient, threadId, pending.record.prepared, pending.record.reply, operationId);
      }
      if (user !== getUsername() || token !== getToken() || base !== getBase()) throw new Error('La session a changé.');
      if (!clearPendingPhoneReply(localStorage, pendingKey, pending.serialized)) throw new Error('La copie locale a changé.');
      setMsgs([...pending.record.prepared.messages, { role: 'assistant', text: pending.record.reply }]);
      setPendingReply({ kind: 'none' }); setQuickNotice('Réponse sauvegardée.');
    } catch (error) { setQuickNotice(error instanceof Error ? error.message : 'Sauvegarde toujours indisponible.'); }
    finally { setBusy(false); }
  };

  if (identityInvalid) return <div className="ph-agent-shell" role="alert">Le compte ou le serveur a changé. L’ancienne conversation est masquée. Fermez puis rouvrez l’Agent ; les modifications non sauvegardées peuvent être perdues.</div>;

  return (
    <div className="ph-agent-shell" data-agent-mobile="1" ref={shellRef}>
      <nav ref={dockRef} className={`ph-agent-dock${dockCollapsed ? ' is-collapsed' : ''}`} aria-label="Actions Atlas Agent">
        {dockCollapsed ? <button type="button" className="ph-agent-dock-expand" aria-expanded="false" onClick={expandAgentDock}>Atlas Agent</button> : <>
        <div className="ph-agent-dock-brand">
          {(onBack || onNavigate) && <button type="button" aria-label="Retour" title="Retour" onClick={() => onBack ? onBack() : onNavigate?.('/m')}><ArrowLeft size={21} /></button>}
          <span className="ph-agent-dock-mark" aria-label="Atlas Agent"><AtlasAgentMascot size={30} /></span>
          <span className="ph-agent-dock-title">Atlas Agent</span>
        </div>
        <div className="ph-agent-dock-actions">
          <button type="button" disabled={busy} title="Historique" aria-label="Historique des discussions" onClick={() => setDialog('history')}><History size={21} /></button>
          <button type="button" disabled={busy || deletingHistory || !!partialReply || preparePending || pendingReply.kind !== 'none'} title="Nouvelle discussion" aria-label="Nouvelle discussion" onClick={newConversation}><MessageSquarePlus size={21} /></button>
          <button type="button" disabled={refreshing} title="Actualiser le contexte" aria-label="Actualiser le contexte" onClick={() => void refreshContext()}><RefreshCw size={21} /></button>
          <button type="button" disabled={busy} title="Quota IA" aria-label="Quota IA" onClick={() => void openQuota()}><Hourglass size={16} aria-hidden="true" /></button>
        </div>
        </>}
      </nav>
      <div className="ph-agent-msgs" ref={listRef} role="log" aria-live="polite" aria-label="Conversation" onScroll={e => onConversationScroll(e.currentTarget)}>
        {quickNotice && <p className="ph-agent-quick-notice" role="status">{quickNotice}</p>}
        {preparePending && <div role="alert"><p>Une préparation interrompue doit être vérifiée avant un nouvel envoi. Le texte non envoyé peut être perdu après fermeture de la page.</p><button type="button" disabled={busy || identityInvalid} onClick={() => void checkInterruptedPrepare()}><TriageCheck size={14} aria-hidden="true" />Vérifier le serveur</button></div>}
        {pendingReply.kind === 'pending' && <div role="status"><p>Une réponse attend la confirmation de sauvegarde. Elle est conservée sur cet appareil, sans renvoyer la question.</p><button type="button" disabled={busy} onClick={() => void recoverReply()}>Réessayer la sauvegarde</button> <button type="button" disabled={busy || deletingHistory || identityInvalid} onClick={preservePendingAndStartNew}>Conserver une copie locale et ouvrir une nouvelle discussion</button></div>}
        {pendingReply.kind === 'invalid' && <p role="alert">Récupération locale indisponible ou invalide. Ne supprimez pas les données de cet appareil.</p>}
        {msgs.length === 0 && <div className="ph-agent-quick" role="group" aria-label="Actions rapides">
            <button type="button" onClick={() => setDialog('activity')}><History size={15} aria-hidden="true" />Mon activité</button>
            <button type="button" onClick={() => setDialog('unlock')}><ShieldCheck size={15} aria-hidden="true" />Déverrouillage</button>
            <button type="button" onClick={() => setDialog('language')}><Globe size={15} aria-hidden="true" />Langue</button>
            <RowActionsMenu label="Plus d’actions rapides" actions={[
              ...(onNavigate ? [{ key: 'updates', label: 'Mises à jour', icon: <RefreshCw size={15} />, onSelect: () => onNavigate('/m/settings/whats-new') }] : []),
              ...(onTheme ? ([['light', 'Thème clair'], ['dark', 'Thème sombre'], ['system', 'Thème système']] as const).map(([theme, label]) => ({ key: theme, label, icon: <Palette size={15} />, onSelect: () => { onTheme(theme); setQuickNotice(`${label} activé.`); } })) : []),
              ...(onNavigate ? [{ key: 'profile', label: 'Modifier mon profil', icon: <UserRound size={15} />, onSelect: () => onNavigate('/m/profile') }] : []),
              { key: 'photo', label: 'Changer ma photo', icon: <Camera size={15} />, onSelect: () => setDialog('photo') },
              { key: 'create', label: getRole() === 'owner' || getRole() === 'admin' ? 'Créer un produit' : 'Demander un produit', icon: <Plus size={15} />, onSelect: () => setShowCreate(true) },
              ...(onNavigate ? [
                { key: 'stock', label: 'Modifier le stock', icon: <Package size={15} />, onSelect: () => onNavigate('/m/scan') },
                { key: 'products', label: 'Produits', icon: <Package size={15} />, onSelect: () => onNavigate('/m/products') },
                { key: 'scan', label: 'Scanner', icon: <ScanLine size={15} />, onSelect: () => onNavigate('/m/scan') },
              ] : []),
            ]} />
          </div>}
        {msgs.length === 0 && <>
          {contextActions.length > 0 && <div className="ph-agent-prompts" aria-label="Suggestions actualisées">
            {contextActions.slice(0, 3).map((item, i) => <button type="button" disabled={busy} key={`${item.title}-${i}`} onClick={() => void send(item.detail ? `${item.title} : ${item.detail}` : item.title)}><Sparkles size={15} aria-hidden="true" />{item.title}</button>)}
            {contextActions.length > 3 && <RowActionsMenu label="Plus de suggestions actualisées" actions={contextActions.slice(3).map((item, i) => ({ key: `${item.title}-${i}`, label: item.title, icon: <Sparkles size={15} />, disabled: busy, onSelect: () => void send(item.detail ? `${item.title} : ${item.detail}` : item.title) }))} />}
          </div>}
          <div className="ph-agent-prompts" aria-label="Questions suggérées"><button type="button" disabled={busy} onClick={() => void send('Quels articles sont en rupture ou à réapprovisionner ?')}>Quels articles sont en rupture ou à réapprovisionner ?</button><button type="button" disabled={busy} onClick={() => void send('Quelles demandes scan sont en attente ?')}>Quelles demandes scan sont en attente ?</button></div>
        </>}
        {msgs.map((m, i) => (
          <div key={i} className={`ph-agent-message ${m.role}`}>
            {m.role === 'assistant' && <AgentMark />}
            <div className="ph-agent-message-content"><span className="ph-agent-message-label">{m.role === 'user' ? 'Vous' : 'Assistant Atlas'}</span><div className={'ph-agent-bubble ' + m.role} dir="auto">{m.role === 'assistant' ? <AgentMarkdown text={parseClarification(m.text).text} /> : m.text}{m.role === 'assistant' && <button type="button" className="theme-toggle ph-agent-copy" aria-label="Copier la réponse" onClick={() => { if (!navigator.clipboard?.writeText) { setCopyNotice('Copie indisponible dans ce navigateur.'); return; } void navigator.clipboard.writeText(m.text).then(() => setCopyNotice('Réponse copiée.'), () => setCopyNotice('Impossible de copier la réponse.')); }}><Copy size={15} aria-hidden="true" /> Copier</button>}</div>{m.role === 'assistant' && parseClarification(m.text).question && <AgentClarification key={`${threadId}-${i}`} question={parseClarification(m.text).question!} disabled={busy || i !== msgs.length - 1} onSubmit={answer => void send(answer)} />}</div>
          </div>
        ))}
        {partialReply && <div className="ph-agent-message assistant"><AgentMark /><div className="ph-agent-message-content"><span className="ph-agent-message-label">{busy ? 'Atlas Agent répond…' : 'Réponse partielle non confirmée'}</span><div className="ph-agent-bubble assistant" dir="auto"><AgentMarkdown text={partialReply} />{!busy && <><button type="button" className="theme-toggle ph-agent-copy" onClick={() => { if (!navigator.clipboard?.writeText) { setCopyNotice('Copie indisponible dans ce navigateur.'); return; } void navigator.clipboard.writeText(partialReply).then(() => setCopyNotice('Réponse partielle copiée.'), () => setCopyNotice('Impossible de copier la réponse.')); }}><TriageCopy size={14} aria-hidden="true" />Copier la réponse partielle</button><button type="button" className="theme-toggle ph-agent-copy" onClick={() => { partialReplyRef.current = ''; setPartialReply(''); setQuickNotice('Réponse partielle écartée.'); }}><TriageX size={14} aria-hidden="true" />Écarter la réponse partielle</button></>}</div></div></div>}
        {copyNotice && <p className="ph-agent-copy-notice" role="status">{copyNotice}</p>}
        {busy && !partialReply ? (
          <div className="ph-agent-message assistant ph-agent-pending" role="status" aria-label="Atlas Agent réfléchit…">
            <span className="ph-agent-avatar ph-agent-avatar--pending" aria-hidden="true"><AtlasLoader mode="inline" size={19} label="" /></span>
            <div className="ph-agent-message-content">
              <span className="ph-agent-message-label ph-agent-shimmer-text">Atlas Agent réfléchit…</span>
              <div className="ph-agent-shimmer" aria-hidden="true"><i /><i /><i /></div>
            </div>
          </div>
        ) : null}
        <p className="ph-agent-disclaimer">Atlas Agent peut se tromper. Votre message est transmis au serveur Atlas et au fournisseur IA configuré. Ne partagez pas de mots de passe ni de données personnelles inutiles.</p>
      </div>
      {showCreate && <PhoneProductCreate onClose={() => setShowCreate(false)} onCreated={direct => { setShowCreate(false); onProductCreated?.(direct); setQuickNotice(direct ? 'Produit créé au catalogue.' : 'Demande envoyée à l’administrateur.'); }} />}
      {dialog === 'activity' && <PhoneAgentActivity onClose={() => setDialog(null)} />}
      {(dialog === 'language' || dialog === 'unlock' || dialog === 'photo') && <PhoneDialog titleId="ph-agent-info-title" onClose={() => setDialog(null)}>
        <h2 id="ph-agent-info-title">{dialog === 'language' ? 'Langue' : dialog === 'unlock' ? 'Déverrouillage' : 'Changer ma photo'}</h2>
        <p>{dialog === 'language' ? 'Bientôt disponible — l’arabe et l’anglais arrivent. La version web est en français pour le moment.' : dialog === 'unlock' ? 'Le déverrouillage de l’appareil est disponible dans l’application Android, pas dans ce navigateur.' : 'Le changement de photo n’est pas encore disponible dans le profil mobile web.'}</p>
        <button type="button" className="ph-btn" onClick={() => setDialog(null)}>Fermer</button>
      </PhoneDialog>}
      {dialog === 'history' && <PhoneDialog titleId="ph-agent-history-title" onClose={() => setDialog(null)}>
        <h2 id="ph-agent-history-title">Historique des discussions</h2>{quickNotice && <p role="status">{quickNotice}</p>}
        {storageMode !== 'r2' && <section aria-label="Conversations serveur">
          <h3>Conversations récentes du serveur</h3><p>Jusqu’à 20 conversations. Les échanges texte compatibles peuvent être repris ; les pièces jointes et actions ne sont pas affichées ici.</p>
          {serverHistoryState === 'loading' && <p role="status">Chargement de l’historique…</p>}
          {serverHistoryState === 'error' && <p role="status">Historique serveur indisponible. Fermez puis rouvrez pour réessayer.</p>}
          {serverHistoryState === 'ready' && !serverHistory?.length && <p>Aucune conversation récente sur le serveur.</p>}
          {serverHistory?.map(t => <button key={t.id} type="button" disabled={serverDetailLoading} onClick={() => void viewServerThread(t)}>{t.title || 'Conversation'}</button>)}
          {serverDetailLoading && <p role="status">Chargement de la conversation…</p>}
          {serverDetail && <div><h4>{serverDetail.title}</h4>{serverDetail.messages.map((m, i) => <p key={i}><strong>{m.role === 'user' ? 'Vous' : 'Atlas Agent'} : </strong>{m.text}</p>)}{serverDetail.resumable ? <button type="button" disabled={busy || deletingHistory || !!partialReply || preparePending || pendingReply.kind !== 'none'} onClick={resumeServerThread}>Reprendre cette discussion</button> : <p>Lecture seule : cette discussion contient des données non compatibles avec le mobile.</p>}</div>}
        </section>}
        <p>Copies enregistrées sur cet appareil pour ce compte.</p>
        {history.filter(t => t.threadId !== threadId).length === 0 && <p>Aucune autre discussion enregistrée.</p>}
        <div className="ph-agent-history-list">{history.filter(t => t.threadId !== threadId).map(t => <div className="ph-agent-history-row" key={t.threadId}><button type="button" disabled={deletingHistory || !!partialReply || preparePending || pendingReply.kind !== 'none'} onClick={() => { if (partialReplyRef.current || preparePending || pendingReply.kind !== 'none' || !archiveCurrent()) return; setThreadId(t.threadId); setMsgs(t.messages); setInput(''); setShowLatest(false); followMessages.current = true; setDialog(null); }}><FollowMessageSquare size={14} aria-hidden="true" />{t.messages.find(m => m.role === 'user')?.text.slice(0, 90) || 'Discussion'}</button><button type="button" disabled={deletingHistory || busy} aria-label={`Supprimer ${t.messages.find(m => m.role === 'user')?.text.slice(0, 90) || 'la discussion'}`} onClick={() => { setQuickNotice(''); setDeleteHistoryId(t.threadId); }}><Trash2 size={16} /></button></div>)}</div>
        {deleteHistoryId && <div role="group" aria-label="Confirmer la suppression"><p>Supprimer cette discussion et son contexte du serveur ? Cette action est définitive.</p><button type="button" disabled={deletingHistory} onClick={() => void deleteSavedConversation(deleteHistoryId)}><TriageCheck size={14} aria-hidden="true" />{deletingHistory ? 'Suppression…' : 'Confirmer la suppression'}</button><button type="button" disabled={deletingHistory} onClick={() => setDeleteHistoryId(null)}><SweepX size={14} aria-hidden="true" />Annuler</button></div>}
        <button type="button" className="ph-btn" onClick={() => setDialog(null)}>Fermer</button>
      </PhoneDialog>}
      {dialog === 'quota' && <PhoneDialog titleId="ph-agent-quota-title" onClose={() => setDialog(null)}>
        <h2 id="ph-agent-quota-title">Quota IA</h2>{policyStatus && <p role="status">{policyStatus}</p>}
        {!policyStatus && policy && (policy.blocked ? <p>Accès à l’Agent bloqué.</p> : policy.isAdmin ? <p>Compte administrateur : quota non limité.</p> : <><p>Jour : {policy.dailyUsed} / {policy.dailyLimit} jetons utilisés{(policy.dailyReserved ?? 0) > 0 ? ` · ${policy.dailyReserved} réservés` : ''}</p><p>Semaine : {policy.weeklyUsed} / {policy.weeklyLimit} jetons utilisés{(policy.weeklyReserved ?? 0) > 0 ? ` · ${policy.weeklyReserved} réservés` : ''}</p></>)}
        <button type="button" className="ph-btn" onClick={() => setDialog(null)}>Fermer</button>
      </PhoneDialog>}
      {showLatest && msgs.length > 0 && <button type="button" className="theme-toggle ph-agent-latest" aria-label="Aller aux derniers messages" onClick={() => { const el = listRef.current; followMessages.current = true; setShowLatest(false); if (el) { el.dataset.phoneProgrammaticScroll = 'true'; el.scrollTop = el.scrollHeight; window.setTimeout(() => { delete el.dataset.phoneProgrammaticScroll; }, 150); } }}><ChevronDown size={20} /></button>}
      {!!demoAiReset && <p role="status">{translate('La limite de l’Agent en démo est atteinte. Hébergez votre propre serveur ou réessayez après minuit UTC.')}</p>}
      <form
        className="ph-agent-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          ref={inputRef}
          className="ph-agent-input"
          dir="auto"
          rows={1}
          maxLength={2500}
          aria-label="Message à l’assistant Atlas"
          enterKeyHint="send"
          placeholder="Écrivez votre question…"
          value={input}
          disabled={busy || !!partialReply || !!demoAiReset || identityInvalid || preparePending || pendingReply.kind !== 'none'}
          onChange={(e) => { const field = e.currentTarget; field.style.height = 'auto'; field.style.height = `${Math.min(120, field.scrollHeight)}px`; setInput(field.value); }}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
        />
        <ModelComingSoon />
        <button
          type="submit"
          className="theme-toggle ph-agent-send"
          disabled={busy || !!partialReply || !!demoAiReset || identityInvalid || preparePending || pendingReply.kind !== 'none' || !input.trim()}
          aria-label="Envoyer"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
            <path d="M22 2L11 13" />
            <path d="M22 2l-7 20-4-9-9-4 20-7z" />
          </svg>
        </button>
      </form>
    </div>
  );
}

