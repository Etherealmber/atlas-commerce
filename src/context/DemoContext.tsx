import { LogOut as TriageLogOut } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { clearToken, getToken } from '../auth';
import { getApiBase } from '../config';
import { returnFromDemo } from '../lib/demoSwitch';
import {
  DEMO_EVENT,
  DEMO_STORAGE_KEY,
  durationLabel,
  formatCountdown,
  getDemoSession,
  isDemoToken,
  markDemoIntroSeen,
  setDemoSession,
  type DemoSessionInfo,
} from '../lib/demoSession';
import '../styles/demo-session.css';
import { translate, t as tr, useLang } from '../i18n/core';

/** Showcase / legal / auth pages: no demo chrome there. */
const PUBLIC_PAGE_RE = /^\/(?:$|login|welcome|verify|privacy|terms|licenses|about|support|supprot|whats-new|android|download|desktop(?:$|\/)|p\/|403|404|error\/)/;

type DemoCtx = { active: boolean; session: DemoSessionInfo | null };

const Ctx = createContext<DemoCtx>({ active: false, session: null });

export function useDemoSession(): DemoCtx {
  return useContext(Ctx);
}

function readActive(): DemoSessionInfo | null {
  const s = getDemoSession();
  return s && isDemoToken(getToken()) ? s : null;
}

async function leaveDemo(reason: 'DEMO_EXPIRED' | 'DEMO_LEFT') {
  const token = getToken();
  if (!isDemoToken(token)) return;
  if (reason === 'DEMO_LEFT' && await returnFromDemo()) return;
  if (getToken() !== token) return;
  clearToken();
  window.location.href = `/login?reason=${reason}`;
}

/** Countdown chip + one-time introduction shown while using the demo sandbox. */
function DemoSessionChrome({ session }: { session: DemoSessionInfo }) {
  const lang = useLang();
  const duration = translate(durationLabel(session.minutes), lang);
  const [now, setNow] = useState(() => Date.now());
  const [introOpen, setIntroOpen] = useState(!session.intro_seen);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const chipRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const moveTo = (x: number, y: number) => {
    const rect = chipRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPosition({ x: Math.max(0, Math.min(x, window.innerWidth - rect.width)), y: Math.max(0, Math.min(y, window.innerHeight - rect.height)) });
  };
  useEffect(() => {
    const clamp = () => { if (position) moveTo(position.x, position.y); };
    window.addEventListener('resize', clamp);
    return () => window.removeEventListener('resize', clamp);
  }, [position]);

  // The Durable Object is authoritative; browser storage is only a display
  // cache. Re-sync on opening and focus without polling once per second.
  useEffect(() => {
    let cancelled = false;
    const sync = async () => {
      const token = getToken();
      if (!isDemoToken(token)) return;
      try {
        const res = await fetch(`${getApiBase()}/api/demo/session`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
        if (cancelled || getToken() !== token) return;
        if (res.status === 401) { leaveDemo('DEMO_EXPIRED'); return; }
        if (!res.ok) return; // keep cached countdown when temporarily offline
        const body = await res.json() as { data?: { expires_at?: number; server_now?: number; idle_minutes?: number } };
        const remaining = Number(body?.data?.expires_at) - Number(body?.data?.server_now);
        if (!Number.isFinite(remaining)) return;
        if (remaining <= 0) { leaveDemo('DEMO_EXPIRED'); return; }
        const current = getDemoSession();
        if (current) {
          const idleMinutes = Number(body?.data?.idle_minutes) || current.idle_minutes || current.minutes;
          const serverExpiry = Date.now() + remaining;
          const legacyPolicy = current.minutes !== idleMinutes || current.idle_minutes !== idleMinutes;
          setDemoSession({ ...current, minutes: idleMinutes, idle_minutes: idleMinutes, expires_at: legacyPolicy ? serverExpiry : Math.max(current.expires_at, serverExpiry) });
        }
      } catch { /* temporary network failure: server still enforces expiry */ }
    };
    void sync();
    window.addEventListener('focus', sync);
    return () => { cancelled = true; window.removeEventListener('focus', sync); };
  }, []);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const left = session.expires_at - now;
  useEffect(() => {
    if (left <= 0) leaveDemo('DEMO_EXPIRED');
  }, [left]);

  const closeIntro = () => {
    markDemoIntroSeen();
    setIntroOpen(false);
  };
  const urgent = left < 3 * 60_000;

  return (
    <>
      <div ref={chipRef} className={`demo-chip${urgent ? ' is-urgent' : ''}${position ? ' is-moved' : ''}`} style={position ? { left: position.x, top: position.y, right: 'auto', bottom: 'auto' } : undefined} role="status" aria-live="off">
        <button type="button" className="demo-chip-drag" aria-label={tr('Déplacer le badge démo')} title={tr('Déplacer le badge démo : glisser ou utiliser les flèches')} onPointerDown={e => { const rect = chipRef.current?.getBoundingClientRect(); if (!rect) return; drag.current = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top }; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={e => { if (drag.current) moveTo(drag.current.left + e.clientX - drag.current.x, drag.current.top + e.clientY - drag.current.y); }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onKeyDown={e => { const delta: Record<string, [number, number]> = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] }; const d = delta[e.key]; const rect = chipRef.current?.getBoundingClientRect(); if (d && rect) { e.preventDefault(); moveTo(rect.left + d[0], rect.top + d[1]); } }}>⋮⋮</button>
        <span className="demo-chip-dot" aria-hidden />
        <span className="demo-chip-label">{tr('Démo')}</span>
        <span className="demo-chip-time" title={tr('Temps avant remise à zéro après inactivité')}>
          {formatCountdown(left)}
        </span>
        <button type="button" className="demo-chip-info" onClick={() => setIntroOpen(true)} aria-label={tr('À propos du mode démo')}>
          i
        </button>
        <button type="button" className="demo-chip-exit" onClick={() => leaveDemo('DEMO_LEFT')}><TriageLogOut size={14} aria-hidden="true" />
          {tr('Quitter')}
        </button>
      </div>
      {introOpen && (
        <div className="demo-intro-backdrop" role="presentation" onClick={closeIntro}>
          <div
            className="demo-intro"
            role="dialog"
            aria-modal="true"
            aria-labelledby="demo-intro-title"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="demo-intro-badge">{tr('Mode démo')}</span>
            <h2 id="demo-intro-title">{tr('{duration} pour tout essayer', { duration })}</h2>
            <ul className="demo-intro-list">
              <li>{tr('Une activité dans la démo relance le délai de {duration} d’inactivité.', { duration })}</li>
              <li><strong>{tr('Remise à zéro automatique')}</strong> : {tr('après {duration} sans activité, les données sont effacées et une nouvelle session peut commencer immédiatement, sous réserve des limites quotidiennes par réseau.', { duration })}</li>
              <li><strong>{tr('Données fictives')}</strong> : {tr('Créez, modifiez ou supprimez librement produits, ventes et clients.')}</li>
              <li><strong>{tr('Aucun accès à vos vraies données')}</strong> : {tr('La démo utilise sa propre base SQLite isolée.')}</li>
            </ul>
            <p className="demo-intro-time">{tr('Temps restant :')} <strong>{formatCountdown(left)}</strong></p>
            <button type="button" className="demo-intro-go" onClick={closeIntro}>
              {tr('Commencer la démo')}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function DemoProvider({ children, renderChrome = true }: { children: ReactNode; renderChrome?: boolean }) {
  const [session, setSession] = useState<DemoSessionInfo | null>(() => readActive());
  const location = useLocation();

  useEffect(() => {
    const sync = () => setSession(readActive());
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === DEMO_STORAGE_KEY || e.key === 'stock_auth_token') sync();
    };
    window.addEventListener(DEMO_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(DEMO_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => { setSession(readActive()); }, [location.pathname]);

  const show = !!session && !PUBLIC_PAGE_RE.test(location.pathname);

  return (
    <Ctx.Provider value={{ active: !!session, session }}>
      {children}
      {renderChrome && show && session && <DemoSessionChrome session={session} />}
    </Ctx.Provider>
  );
}

/** Mount inside the authenticated route gate so session sync cannot race it. */
export function GatedDemoChrome() {
  const { session } = useDemoSession();
  const { pathname } = useLocation();
  return session && !PUBLIC_PAGE_RE.test(pathname) ? <DemoSessionChrome session={session} /> : null;
}
