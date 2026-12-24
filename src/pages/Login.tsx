import { Fingerprint as FollowFingerprint, KeyRound as FollowKeyRound, LogIn as FollowLogIn, RefreshCw as FollowRefreshCw, UserRound as FollowUserRound } from 'lucide-react';
import { ArrowLeft as TriageArrowLeft, ArrowRight as TriageArrowRight } from 'lucide-react';
import { RefreshCw as SweepRefreshCw } from 'lucide-react';
import { LANGS, setLang, useLang } from '../i18n/core';
import { useState, useEffect, useRef } from 'react';
import { AtlasLockup } from '../components/brand/AtlasLockup';
import { AtlasLoader } from '../components/brand/AtlasLoader';
import '../styles/login-auth.css';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { setToken, clearToken, getToken, setProfileCache, isLoggedIn, isStockRole, sanitizeAvatarUrl, listSavedAccounts, applyDesktopSession } from '../auth';
import { DesktopBridgeError, desktopGetSessionStatus, desktopLogin, desktopLogout, desktopVerifyOtp, getDesktopBridge } from '../lib/desktopBridge';

import { desktopLoginReturn } from '../lib/desktopApproval';

const DEMO_RETRY_DELAYS_MS = [350, 700, 1200, 2000, 3000] as const;
const DEMO_MAX_ATTEMPTS = DEMO_RETRY_DELAYS_MS.length + 1;

type DemoLoginContext = { fp: string; native: boolean; tsToken: string; retryToken: string; username: string; password: string };
type LoginResponseData = {
  code?: string;
  error?: string;
  retryable?: boolean;
  needs_otp?: boolean;
  message?: string;
  token?: string;
  ip?: string;
  username?: string;
  role?: string;
  display_name?: string;
  avatar_url?: string;
  retry_token?: string;
};

/** v0.7.3 — après connexion : /dashboard (l'accueil `/` est public, sans redirect). */
function postLoginPath(fallback = '/dashboard'): string {
  return desktopLoginReturn() || fallback;
}

import { APP_BUILD_DATE, APP_NAME, APP_VERSION, APP_GITHUB } from '../version';
import { getApiBase } from '../config';
import { validateLoginForm, firstError } from '../lib/formValidate';
import { resolveLoginErrorMessage } from '../lib/loginError';
import { fetchDemoConfig, isDemoToken, setDemoSession, startDemoGuides, type DemoConfig } from '../lib/demoSession';
import { motion, AnimatePresence } from 'motion/react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../api';
import {
  getCachedFingerprint,
  isBiometricAvailable,
  isWebAuthnAvailable,
  registerWebAuthn,
  authenticateWebAuthn,
  setStoredBiometricCredentialId,
  getStoredBiometricCredentialId,
  getDeviceLabel,
  getDeviceMeta,
} from '../fingerprint';


/**
 * True only for embedded native shell (Capacitor) — NOT mobile browsers.
 * Chrome/Safari on phone must still show Turnstile.
 * The Gradle Android app never loads this page; it hits the Worker API with OkHttp.
 */
function isMobileLogin() {
  try {
    if (typeof window === 'undefined') return false;
    if (window.matchMedia('(max-width: 768px)').matches) return true;
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')) return true;
  } catch { /* */ }
  return false;
}
/** Installed PWA / standalone display mode */
function isPwaLogin() {
  try {
    if (typeof window === 'undefined') return false;
    const mq = window.matchMedia('(display-mode: standalone)').matches;
    const ios = !!(navigator as any).standalone;
    return mq || ios;
  } catch {
    return false;
  }
}
/** Load Turnstile on web desktop, mobile browser, and PWA — not pure Capacitor shell */
function shouldLoadTurnstile() {
  // Desktop WebView real login uses the host bridge, but the public demo login
  // still goes through the browser endpoint and needs its Turnstile token.
  return !isNativeClient();
}
function isNativeClient(): boolean {
  try {
    const cap = (window as any).Capacitor;
    if (cap?.isNativePlatform?.()) return true;
    if (cap?.getPlatform) {
      const plat = String(cap.getPlatform() || '').toLowerCase();
      if (plat === 'android' || plat === 'ios') return true;
    }
    // Only treat as native if Capacitor bridge is present (not a normal mobile browser)
    if (cap && typeof cap.isNativePlatform === 'function') return true;
    const ua = navigator.userAgent || '';
    if (/Atlas-Android|Atlas-iOS/i.test(ua)) return true;
  } catch { /* */ }
  return false;
}

const REASON_MESSAGES: Record<string, string> = {
  UNAUTHORIZED: 'Reconnectez-vous pour continuer (session terminée ou compte mis à jour).',
  IP_CHANGED: 'Votre adresse IP a changé. Veuillez vous reconnecter.',
  DEVICE_CHANGED: 'Un appareil différent a été détecté. Veuillez vous reconnecter.',
  BAD_PASSWORD: 'Identifiant ou mot de passe incorrect.',
  RATE_LIMITED: 'Trop de tentatives. Attendez 15 minutes ou changez de réseau.',
  NO_PASSWORD_CONFIGURED: 'Connexion indisponible. Contactez l’administrateur.',
  OTP_DELIVERY_FAILED: 'Impossible d’envoyer le code. Réessayez plus tard.',
  BAD_OTP: 'Code incorrect. Veuillez réessayer.',
  OTP_EXPIRED: 'Code expiré. Veuillez recommencer la connexion.',
  OTP_REQUIRED: 'Veuillez saisir le code reçu par e-mail.',
  OTP_NOT_REQUESTED: 'Aucun code demandé. Veuillez d\'abord saisir votre mot de passe.',
  DEVICE_NOT_TRUSTED: 'Appareil non reconnu. Utilisez le mot de passe.',
  BIOMETRIC_MISMATCH: 'Biométrie / clé non reconnue. Utilisez le mot de passe.',
  NO_CREDENTIALS: 'Aucune biométrie enregistrée. Utilisez le mot de passe.',
  TURNSTILE_FAILED: 'Vérification anti-bot échouée. Rechargez la page.',
  DEVICE_REVOKED: 'Cet appareil a été révoqué depuis un autre appareil. Reconnectez-vous pour restaurer l’accès.',
  DEMO_EXPIRED: 'Votre espace de démo a été réinitialisé après 15 minutes sans activité. Vous pouvez en démarrer un nouveau, sous réserve des limites quotidiennes par réseau.',
  DEMO_LEFT: 'Vous avez quitté le mode démo. La base fictive sera réinitialisée après 15 minutes sans activité.',
  DEMO_QUOTA: 'La limite quotidienne de connexions ou de nouvelles sessions de démo est atteinte pour cette adresse IP. Réessayez après minuit UTC.',
  DEMO_UNAVAILABLE: 'Le mode démo est momentanément indisponible. Réessayez plus tard.',
};


function LoginPcQrPanel({ onSuccessFlash }: { onSuccessFlash?: () => void }) {
  const [qrUrl, setQrUrl] = useState('');
  // v0.7.7 — session QR injoignable : message + bouton Réessayer au lieu d'un « … » éternel
  const [qrFailed, setQrFailed] = useState(false);
  const qrAutoRetried = useRef(false);
  const [token, setTok] = useState('');
  const [, setLeft] = useState(60);
  const [phase, setPhase] = useState<'wait' | 'claimed' | 'done' | 'denied'>('wait');
  const [who, setWho] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const navigate = useNavigate();
  const pausedRef = useRef(false);

  const refresh = async () => {
    try {
      const res = await api.qrPcSession();
      const d = res.data;
      if (d?.token && d?.qr_url) {
        setTok(d.token);
        setQrUrl(d.qr_url);
        setLeft(60);
        setPhase('wait');
        setWho('');
        setAvatarUrl('');
        pausedRef.current = false;
        setQrFailed(false);
      } else {
        setQrFailed(true);
      }
    } catch {
      setQrFailed(true);
    }
  };

  useEffect(() => {
    if (isMobileLogin()) return;
    void refresh();
    // un seul retry automatique silencieux si le premier appel meurt (réseau lent)
    const t = window.setTimeout(() => {
      if (!qrAutoRetried.current) {
        qrAutoRetried.current = true;
        setQrUrl((cur) => {
          if (!cur) void refresh();
          return cur;
        });
      }
    }, 9000);
    return () => window.clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!token || isMobileLogin() || phase !== 'wait') return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      setLeft((n) => {
        if (n <= 1) {
          if (!pausedRef.current) void refresh();
          return 60;
        }
        return n - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [token, phase]);

  useEffect(() => {
    if (!token || isMobileLogin()) return;
    let stopped = false;
    let timer: number | undefined;
    let inFlight = false;
    const poll = async () => {
      if (stopped || inFlight) return;
      window.clearTimeout(timer);
      inFlight = true;
      if (document.visibilityState === 'hidden') {
        inFlight = false;
        timer = window.setTimeout(poll, 4000);
        return;
      }
      try {
        const st = await api.qrLoginStatus(token);
        if (stopped) return;
        const s = st.data?.status || '';
        if (st.data?.display_name || st.data?.username) {
          setWho(String(st.data.display_name || st.data.username));
        }
        if (st.data?.avatar_url) setAvatarUrl(sanitizeAvatarUrl(String(st.data.avatar_url)));
        if (s === 'claimed' || (st.data?.has_device && s !== 'denied' && s !== 'expired')) {
          if (phase !== 'done' && phase !== 'denied') {
            setPhase('claimed');
            pausedRef.current = true;
          }
        }
        if (s === 'approved') {
          const fp = (await getCachedFingerprint()) || 'none';
          if (stopped) return;
          const fin = await api.qrLoginComplete(token, { fingerprint: fp });
          if (stopped) return;
          if (fin.data?.token) {
            setToken(fin.data.token, undefined, fin.data.username, fin.data.role);
            setProfileCache({
              username: fin.data.username,
              role: fin.data.role,
              display_name: (fin.data as any).display_name || who || fin.data.username,
              avatar_url: (fin.data as any).avatar_url || avatarUrl || null,
            });
            // Warm full profile for topbar (photo + name)
            try {
              const me = await api.getMe();
              const m = (me as any)?.data || me;
              if (m) {
                setProfileCache({
                  username: m.username || fin.data.username,
                  role: m.role || fin.data.role,
                  display_name: m.display_name,
                  avatar_url: m.avatar_url,
                });
              }
            } catch { /* */ }
            setPhase('done');
            onSuccessFlash?.();
            window.setTimeout(() => navigate(postLoginPath(), { replace: true }), 1100);
            return;
          }
        }
        if (s === 'denied') {
          setPhase('denied');
          pausedRef.current = true;
        }
        if (s === 'expired' && phase === 'wait') {
          void refresh();
        }
      } catch { /* */ }
      inFlight = false;
      if (!stopped) timer = window.setTimeout(poll, 4000);
    };
    // The public D1 status read is authoritative; QR updates are polled without
    // the retired MobileHub WebSocket notification path.
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [token, navigate, phase, onSuccessFlash]);

  if (isMobileLogin()) return null;

  return (
    <div className="atlas-login-qr-panel">
      <AnimatePresence mode="wait">
        {phase === 'wait' ? (
          <motion.div
            key="qr"
            className="atlas-login-qr-stage"
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.88, filter: 'blur(6px)' }}
            transition={{ type: 'spring', stiffness: 280, damping: 26 }}
          >
            <div className="atlas-login-qr-frame">
              {qrUrl ? (
                <QRCodeSVG
                  value={qrUrl}
                  size={180}
                  level="H"
                  bgColor="#ffffff"
                  fgColor="#0a0a0a"
                  imageSettings={{
                    src: '/atlas-icon-light.png',
                    height: 40,
                    width: 40,
                    excavate: true,
                  }}
                />
              ) : qrFailed ? (
                <div className="atlas-login-qr-failed">
                  <p>QR indisponible pour le moment.</p>
                  <button type="button" className="atlas-login-qr-retry" onClick={() => void refresh()}>
                    Réessayer
                  </button>
                </div>
              ) : (
                <span className="atlas-login-qr-loading">…</span>
              )}
            </div>
            <h2 className="atlas-login-qr-title">Connexion avec un QR</h2>
            <p className="atlas-login-qr-hint">
              Scannez avec l’<strong>app Atlas</strong> pour vous connecter instantanément.
            </p>
            {typeof window !== 'undefined' && window.PublicKeyCredential ? (
              <button
                type="button"
                className="atlas-login-passkey-link"
                onClick={() => window.dispatchEvent(new CustomEvent('atlas-login-passkey'))}
              ><FollowKeyRound size={14} aria-hidden="true" />
                Ou se connecter avec une passkey
              </button>
            ) : null}
            <Link to="/android" className="atlas-login-passkey-link atlas-login-android-btn">
              Télécharger l&apos;app Android
            </Link>
          </motion.div>
        ) : phase === 'claimed' ? (
          <motion.div
            key="claimed"
            className="atlas-login-qr-stage atlas-login-qr-waiting-block"
            initial={{ opacity: 0, scale: 0.7, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 1.05 }}
            transition={{ type: 'spring', stiffness: 260, damping: 22 }}
          >
            <motion.div
              className="atlas-login-qr-avatar-lg"
              initial={{ scale: 0.5, rotate: -8 }}
              animate={{ scale: 1, rotate: 0 }}
              transition={{ type: 'spring', stiffness: 320, damping: 18, delay: 0.05 }}
              aria-hidden
            >
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt=""
                  className="atlas-login-qr-avatar-img"
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    const el = e.target as HTMLImageElement;
                    el.style.display = 'none';
                    const sib = el.parentElement?.querySelector('.atlas-login-qr-avatar-letter') as HTMLElement | null;
                    if (sib) sib.style.display = 'flex';
                  }}
                />
              ) : null}
              <span
                className="atlas-login-qr-avatar-letter"
                style={{ display: avatarUrl ? 'none' : 'flex' }}
              >
                {(who || '?').slice(0, 1).toUpperCase()}
              </span>
            </motion.div>
            <h2 className="atlas-login-qr-title">Vérifiez votre téléphone !</h2>
            <p className="atlas-login-qr-hint">
              Acceptez sur le téléphone pour <strong>{who || '…'}</strong>
            </p>
            <button type="button" className="atlas-login-passkey-link" onClick={() => void refresh()}><FollowRefreshCw size={14} aria-hidden="true" />
              Ce n’est pas moi — recommencer
            </button>
          </motion.div>
        ) : phase === 'denied' ? (
          <motion.div
            key="denied"
            className="atlas-login-qr-stage atlas-login-qr-denied"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ type: 'spring', stiffness: 260, damping: 24 }}
          >
            <div className="atlas-login-qr-denied-icon" aria-hidden>
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="10" />
                <path d="m15 9-6 6M9 9l6 6" />
              </svg>
            </div>
            <h2 className="atlas-login-qr-title">Connexion refusée</h2>
            <p className="atlas-login-qr-hint">
              L’autorisation a été refusée sur le téléphone.
            </p>
            <button type="button" className="atlas-login-qr-retry" onClick={() => void refresh()}><SweepRefreshCw size={14} aria-hidden="true" />
              Réessayer
            </button>
          </motion.div>
        ) : (
          <motion.div
            key="done"
            className="atlas-login-qr-stage atlas-login-qr-waiting-block"
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.35 }}
          >
            <motion.div
              className="atlas-login-qr-avatar-lg atlas-login-qr-avatar-lg--ok"
              initial={{ scale: 0.85 }}
              animate={{ scale: [0.85, 1.06, 1] }}
              transition={{ duration: 0.55 }}
              aria-hidden
            >
              {avatarUrl ? (
                <img src={avatarUrl} alt="" className="atlas-login-qr-avatar-img" referrerPolicy="no-referrer" />
              ) : (
                <span className="atlas-login-qr-avatar-letter" style={{ display: 'flex' }}>
                  {(who || '?').slice(0, 1).toUpperCase()}
                </span>
              )}
            </motion.div>
            <h2 className="atlas-login-qr-title">Connexion…</h2>
            <p className="atlas-login-qr-hint">
              Bienvenue <strong>{who || ''}</strong>
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}


export default function Login() {
  const uiLang = useLang();
  useEffect(() => {
    document.documentElement.classList.add('atlas-login-page');
    return () => document.documentElement.classList.remove('atlas-login-page');
  }, []);
  useEffect(() => {
    const onPk = () => { void loginWithWebAuthnRef.current?.(); };
    window.addEventListener('atlas-login-passkey', onPk);
    return () => window.removeEventListener('atlas-login-passkey', onPk);
  }, []);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // v0.7 — never prefill an identity: the field starts empty (placeholder only).
  const [username, setUsername] = useState('');
  const [chooseAfterDemo, setChooseAfterDemo] = useState(() => params.get('reason') === 'DEMO_EXPIRED');
  const [savedLoginAccounts] = useState(() => listSavedAccounts().filter(account => !isDemoToken(account.token)));
  const [password, setPassword] = useState('');
  const [usernameConfirmed, setUsernameConfirmed] = useState(() => !isMobileLogin() && !isNativeClient());
  const [otp, setOtp] = useState('');
  const [step, setStep] = useState<'password' | 'otp'>('password');
  const [loading, setLoading] = useState(false);
  const loginWithWebAuthnRef = useRef<(() => void) | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState(
    params.get('reason') ? REASON_MESSAGES[params.get('reason')!] || 'Veuillez vous connecter pour continuer.' : ''
  );
  const [info, setInfo] = useState('');
  const [demoWelcome, setDemoWelcome] = useState<{ phase: 'loading' | 'error'; error?: string } | null>(null);
  const demoLoginRef = useRef<DemoLoginContext | null>(null);
  const [deviceTrusted, setDeviceTrusted] = useState(false);
  const [bioAvailable, setBioAvailable] = useState(false);
  const [hasCredentials, setHasCredentials] = useState(false);
  const [offerBioSetup, setOfferBioSetup] = useState(false);
  const [passwordConfigured, setPasswordConfigured] = useState(true);
  const [demoConfig, setDemoConfig] = useState<DemoConfig | null>(null);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  const [turnstileConfigState, setTurnstileConfigState] = useState<'loading' | 'ready' | 'error'>(() => shouldLoadTurnstile() ? 'loading' : 'ready');
  const [turnstileConfigNonce, setTurnstileConfigNonce] = useState(0);
  const [, setTurnstileToken] = useState('');
  const [turnstileHint, setTurnstileHint] = useState(false);
  // v0.7.7 — retry manuel du widget Turnstile (re-render complet)
  const [turnstileNonce, setTurnstileNonce] = useState(0);
  const [turnstileTheme, setTurnstileTheme] = useState<'light' | 'dark'>(() =>
    typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light',
  );
  const turnstileTokenRef = useRef('');
  /** Time (ms) of a submit attempted before the Turnstile token existed. */
  const pendingSubmitAt = useRef(0);
  const turnstileWidgetId = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    const sync = () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      setTurnstileTheme((prev) => (prev === next ? prev : next));
    };
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);
  const [showPassword, setShowPassword] = useState(false);
  const [, setIsTyping] = useState(false);
  const [, setLoginFailed] = useState(false);
  const [, setLoginSuccess] = useState(false);
  const [, setPageExit] = useState(false);
  const [remember30, setRemember30] = useState(() => {
    try {
      return localStorage.getItem('atlas_remember_login') === '1';
    } catch {
      return false;
    }
  });

  /** Huddle-style character mood from focus + password visibility */

  useEffect(() => {
    try {
      const st = sessionStorage.getItem('atlas_session_toast');
      if (st) {
        sessionStorage.removeItem('atlas_session_toast');
        setError((prev) => prev || st);
      }
    } catch { /* */ }
  }, []);

  useEffect(() => {
    let alive = true;
    // Already signed in → leave login (do not clear session)
    const reason = params.get('reason');
    if (!reason && isLoggedIn()) {
      navigate(postLoginPath(isStockRole() ? '/products' : '/dashboard'), { replace: true });
      return;
    }
    // Forced re-login (session expired, etc.)
    if (reason) {
      if (getDesktopBridge()) void desktopLogout().catch(() => undefined);
      clearToken();
      try { window.history.replaceState({}, '', '/login'); } catch { /* */ }
    } else if (getDesktopBridge()) {
      // Desktop WebView reload: restore the token-free session from the vault.
      void desktopGetSessionStatus().then((session) => {
        if (!alive || !session || isLoggedIn()) return;
        applyDesktopSession(session);
        navigate(postLoginPath(isStockRole() ? '/products' : '/dashboard'), { replace: true });
      }).catch(() => undefined);
    }
    (async () => {
      try {
        const fp = await Promise.race([
        getCachedFingerprint().catch(() => 'none'),
        new Promise<string>((r) => setTimeout(() => r('none'), 3500)),
      ]);
        const bio = await isBiometricAvailable().catch(() => false);
        setBioAvailable(bio && isWebAuthnAvailable());
        const res = await fetch(`${getApiBase()}/api/auth/device-status`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Device-Fingerprint': fp },
          body: JSON.stringify({ fingerprint: fp }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          trusted?: boolean;
          biometric_registered?: boolean;
          credential_count?: number;
          password_configured?: boolean;
        };
        if (data.trusted) setDeviceTrusted(true);
        if (data.biometric_registered || (data.credential_count ?? 0) > 0) setHasCredentials(true);
        if (data.password_configured === false) {
          setPasswordConfigured(false);
          setError('Connexion indisponible. Contactez l’administrateur.');
        }
      } catch { /* ignore */ }
    })();
    return () => { alive = false; };
  }, []);

  // Do not silently treat an unavailable config endpoint as a disabled widget:
  // the login server may still require a valid challenge.
  useEffect(() => {
    if (!shouldLoadTurnstile()) { setTurnstileConfigState('ready'); return; }
    let alive = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    setTurnstileConfigState('loading');
    const client = isPwaLogin() ? 'pwa' : isMobileLogin() ? 'mobile-web' : 'web';
    void (async () => {
      try {
        // A query hint avoids a non-simple cross-origin request just to fetch
        // public widget configuration. Login itself still uses the server's
        // existing client policy and sends the verification token.
        const response = await fetch(`${getApiBase()}/api/auth/turnstile-config?client=${encodeURIComponent(client)}`, {
          signal: controller.signal, cache: 'no-store',
        });
        if (response.ok === false) throw new Error('config unavailable');
        const json = await response.json() as { data?: { enabled?: boolean; site_key?: string } };
        if (typeof json?.data?.enabled !== 'boolean' || (json.data.enabled && !String(json.data.site_key || '').trim())) throw new Error('invalid config');
        if (!alive) return;
        setTurnstileSiteKey(json.data.enabled ? String(json.data.site_key).trim() : null);
        setTurnstileConfigState('ready');
      } catch {
        if (!alive) return;
        setTurnstileSiteKey(null);
        setTurnstileConfigState('error');
      } finally { window.clearTimeout(timeout); }
    })();
    return () => { alive = false; window.clearTimeout(timeout); controller.abort(); };
  }, [turnstileConfigNonce]);

  useEffect(() => {
    let alive = true;
    void fetchDemoConfig(getApiBase()).then((cfg) => { if (alive && cfg?.enabled) setDemoConfig(cfg); });
    return () => { alive = false; };
  }, []);
  // The demo account works even when no real password is configured (local / preview).
  const formLocked = !passwordConfigured && !demoConfig?.enabled;

  useEffect(() => {
    if (!turnstileSiteKey || !usernameConfirmed || step !== 'password' || offerBioSetup || chooseAfterDemo) return;
    let cancelled = false;
    let widgetId: string | undefined;
    let rendered = false;
    let poll: number | undefined;
    const timers: number[] = [];
    const el = document.getElementById('cf-turnstile');
    if (!el) return;
    turnstileTokenRef.current = '';
    setTurnstileToken('');
    setTurnstileHint(false);

    const scriptSelector = 'script[src*="challenges.cloudflare.com/turnstile/v0/api.js"]';
    let script = document.querySelector<HTMLScriptElement>(scriptSelector);
    if (!(window as any).turnstile && !script) {
      script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
    }
    const fail = () => {
      if (!cancelled) {
        window.clearInterval(poll);
        turnstileTokenRef.current = '';
        setTurnstileToken('');
        setTurnstileHint(true);
      }
    };
    const tryRender = () => {
      if (cancelled || rendered) return;
      const ts = (window as any).turnstile;
      if (!ts?.render) return;
      try {
        // Flexible widgets fit cleanly on 280px+ containers; compact is only for ultra-narrow boxes.
        const measuredWidth = Math.max(el.clientWidth || 0, el.parentElement?.clientWidth || 0);
        const size = measuredWidth < 280 ? 'compact' : 'flexible';
        widgetId = ts.render(el, {
          sitekey: turnstileSiteKey,
          callback: (token: string) => {
            if (cancelled) return;
            turnstileTokenRef.current = token;
            setTurnstileToken(token);
            setTurnstileHint(false);
            // The user already pressed « Continuer » while the widget was
            // still working: resume that login (within 2 minutes).
            if (pendingSubmitAt.current && Date.now() - pendingSubmitAt.current < 120_000) {
              pendingSubmitAt.current = 0;
              // Microtask: the submit handler reads the token from the ref. The
              // form is looked up at dispatch time (never a stale node), and a
              // synthetic submit event reaches React's onSubmit in every
              // browser without a native navigation.
              void Promise.resolve().then(() => {
                const form = (document.getElementById('cf-turnstile') || el).closest('form');
                if (form?.isConnected) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
              });
            }
          },
          'refresh-expired': 'auto',
          retry: 'auto',
          'expired-callback': fail,
          'error-callback': fail,
          'timeout-callback': fail,
          theme: turnstileTheme,
          appearance: 'always',
          size,
        });
        rendered = true;
        window.clearInterval(poll);
        turnstileWidgetId.current = widgetId;
        timers.push(window.setTimeout(() => {
          if (!cancelled && !turnstileTokenRef.current) setTurnstileHint(true);
        }, 15000));
      } catch { fail(); }
    };
    script?.addEventListener('load', tryRender);
    script?.addEventListener('error', fail);
    if (script && !script.isConnected) document.head.appendChild(script);
    poll = window.setInterval(tryRender, 200);
    tryRender();
    timers.push(window.setTimeout(() => {
      window.clearInterval(poll);
      if (!rendered) fail();
    }, 10000));
    return () => {
      cancelled = true;
      window.clearInterval(poll);
      timers.forEach((timer) => window.clearTimeout(timer));
      script?.removeEventListener('load', tryRender);
      script?.removeEventListener('error', fail);
      try { if (widgetId != null) (window as any).turnstile?.remove?.(widgetId); } catch { /* */ }
      el.replaceChildren();
      if (turnstileWidgetId.current === widgetId) turnstileWidgetId.current = undefined;
      turnstileTokenRef.current = '';
    };
  }, [turnstileSiteKey, turnstileNonce, turnstileTheme, step, offerBioSetup, usernameConfirmed, chooseAfterDemo]);

  const afterToken = (data: any, justTrusted?: boolean, immediate = false) => {
    setToken(data.token, data.ip, (data.username || username).trim().toLowerCase(), data.role || 'user');
    if (data.demo?.active && Number.isFinite(Number(data.demo.expires_at))) {
      setDemoSession({
        started_at: Number(data.demo.started_at),
        expires_at: Number(data.demo.expires_at),
        minutes: Number(data.demo.minutes),
        idle_minutes: Number(data.demo.idle_minutes || data.demo.minutes),
        window_hours: Number(data.demo.window_hours),
        message: data.demo.message,
        intro_seen: data.demo.state === 'active',
      });
      // Fresh demo generation → welcome guide + guided tour, like a first install.
      if (data.demo.state !== 'active') startDemoGuides();
    }
    if (data.display_name != null || data.avatar_url != null) {
      setProfileCache({
        display_name: data.display_name,
        avatar_url: data.avatar_url,
        username: data.username,
        role: data.role,
      });
    }
    // Warm profile (avatar + display name) for sidebar / phone
    // Share the profile request with the shell warm-up; never apply it to a
    // different session if the user switches while it is in flight.
    void api.getMe()
      .then((j: unknown) => {
        if (getToken() !== data.token) return;
        const m = ((j as { data?: Record<string, any> } | null)?.data) || {};
        setProfileCache({
          display_name: m.display_name,
          avatar_url: m.avatar_url,
          username: m.username,
          role: m.role,
        });
      })
      .catch(() => {});
    // Only the opt-in desktop flow resumes consent; login/OTP themselves are unchanged.
    if (desktopLoginReturn()) { navigate('/login/desktop', { replace: true }); return; }
    // Demo sandbox: never offer passkey/biometric enrolment for a throwaway
    // account that resets after 15 minutes of inactivity — go straight to the app.
    const skipBioOffer = !!data.demo?.active || isDemoToken(data.token);
    if (!skipBioOffer && (justTrusted || data.trusted_device) && isWebAuthnAvailable() && !getStoredBiometricCredentialId() && !hasCredentials) {
      setOfferBioSetup(true);
      setInfo(
        justTrusted
          ? 'Appareil de confiance enregistré. Activez biométrie ou clé de sécurité ?'
          : 'Connexion réussie. Activez biométrie ou clé de sécurité pour la prochaine fois ?'
      );
      return;
    }
    setLoginSuccess(true);
      setPageExit(true);
      if (immediate) { navigate(postLoginPath(), { replace: true }); return; }
      window.setTimeout(() => navigate(postLoginPath(), { replace: true }), 1100);
  };


  const completeDesktopSession = (session: Parameters<typeof applyDesktopSession>[0]) => {
    if (!session || session.state !== 'authenticated') {
      setError('Réponse invalide du serveur.');
      return;
    }
    applyDesktopSession(session);
    setDeviceTrusted(true);
    setLoginSuccess(true);
    setPageExit(true);
    window.setTimeout(() => navigate(postLoginPath(), { replace: true }), 1100);
  };

  const desktopErrorMessage = (code: string): string => {
    if (code === 'invalid_credentials') return REASON_MESSAGES.BAD_PASSWORD;
    if (code === 'rate_limited') return REASON_MESSAGES.RATE_LIMITED;
    if (code === 'invalid_otp') return REASON_MESSAGES.BAD_OTP;
    if (code === 'otp_required') return REASON_MESSAGES.OTP_REQUIRED;
    if (code === 'timeout') return 'Délai dépassé. Réessayez.';
    return 'Connexion indisponible. Réessayez.';
  };

  const resetTurnstile = () => {
    turnstileTokenRef.current = '';
    setTurnstileToken('');
    try {
      const ts = (window as any).turnstile;
      const id = turnstileWidgetId.current;
      if (ts?.reset && id != null) ts.reset(id);
    } catch { /* */ }
  };

  /** v0.7.7 — le widget a échoué (réseau filtré, CSP tiers…) : on le remonte de zéro. */
  const retryTurnstile = () => {
    setTurnstileHint(false);
    pendingSubmitAt.current = 0;
    turnstileTokenRef.current = '';
    setTurnstileToken('');
    if (turnstileConfigState !== 'ready' || !turnstileSiteKey) {
      setTurnstileConfigNonce((n) => n + 1);
      return;
    }
    // A blocked/failed script must be reloaded, not just the empty container.
    if (!(window as any).turnstile?.render) {
      document.querySelector('script[src*="challenges.cloudflare.com/turnstile/v0/api.js"]')?.remove();
    }
    setTurnstileNonce((n) => n + 1);
  };

  /** Bounded background wake/retry loop for the demo welcome screen. */
  const runDemoLogin = async (context: DemoLoginContext) => {
    setLoading(true);
    setError('');
    setDemoWelcome({ phase: 'loading' });
    let res: Response | null = null;
    let data: LoginResponseData = {};
    try {
      for (let attempt = 0; attempt < DEMO_MAX_ATTEMPTS; attempt++) {
        const controller = new AbortController();
        const attemptTimeout = window.setTimeout(() => controller.abort(), 20_000);
        try {
          res = await fetch(`${getApiBase()}/api/auth/login`, {
            method: 'POST',
            signal: controller.signal,
            headers: {
              'Content-Type': 'application/json',
              'Accept-Language': uiLang,
              'X-Device-Fingerprint': context.fp,
              'X-Atlas-Client': context.native ? 'native' : 'web',
            },
            body: JSON.stringify({
              username: context.username,
              password: context.password,
              fingerprint: context.fp,
              turnstile_token: context.native ? '' : context.tsToken,
              client: context.native ? 'native' : 'web',
              ...(context.retryToken ? { demo_retry_token: context.retryToken } : {}),
            }),
          });
          data = (await res.json().catch(() => ({}))) as LoginResponseData;
        } catch (cause) {
          if (attempt >= DEMO_MAX_ATTEMPTS - 1) throw cause;
          await new Promise((resolve) => window.setTimeout(resolve, DEMO_RETRY_DELAYS_MS[attempt] ?? 3000));
          continue;
        } finally {
          window.clearTimeout(attemptTimeout);
        }
        if (typeof data.retry_token === 'string' && data.retry_token) {
          context.retryToken = data.retry_token;
        }
        const warming = res.status === 503 && data.code === 'DEMO_UNAVAILABLE' && (data.retryable === true || !!data.retry_token);
        if (!warming || attempt >= DEMO_MAX_ATTEMPTS - 1) break;
        await new Promise((resolve) => window.setTimeout(resolve, DEMO_RETRY_DELAYS_MS[attempt] ?? 3000));
      }
      if (!res) throw new Error('empty-response');
      if (!res.ok) {
        const exhausted = res.status === 503 && data.code === 'DEMO_UNAVAILABLE';
        const message = exhausted
          ? 'Le mode démo met plus de temps que prévu. Réessayez dans quelques instants.'
          : resolveLoginErrorMessage(data.code, data.error, REASON_MESSAGES, 'Échec de la connexion.');
        setDemoWelcome({ phase: 'error', error: message });
        if (data.code === 'TURNSTILE_FAILED') resetTurnstile();
        return;
      }
      if (data.needs_otp) {
        setDemoWelcome(null);
        setStep('otp');
        setInfo(data.message || 'Un code de vérification a été envoyé.');
        return;
      }
      if (data.token) {
        setDeviceTrusted(true);
        afterToken(data, false, true);
        return;
      }
      setDemoWelcome({ phase: 'error', error: 'Réponse invalide du serveur.' });
    } catch {
      setDemoWelcome({ phase: 'error', error: 'Erreur réseau. Vérifiez votre connexion et réessayez.' });
    } finally {
      setLoading(false);
    }
  };

  const retryDemoLogin = () => {
    const context = demoLoginRef.current;
    if (!context) return;
    void runDemoLogin(context);
  };

  const submitPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const fe = validateLoginForm({ username, password });
    setFieldErrors(fe);
    if (Object.keys(fe).length) { setError(firstError(fe) || 'Identifiants manquants.'); return; }
    if (!password) {
      setError('Veuillez saisir votre mot de passe.');
      return;
    }
    const isDemoLogin = username.trim().toLowerCase() === 'test' && password === 'test';
    // A desktop real login goes straight to the host bridge and never needs a
    // browser Turnstile token; the public demo still does.
    if (!(getDesktopBridge() && !isDemoLogin) && shouldLoadTurnstile() && turnstileConfigState !== 'ready') {
      setError(turnstileConfigState === 'loading' ? 'Chargement de la vérification de sécurité…' : 'La vérification de sécurité est indisponible. Réessayez avant de vous connecter.');
      setTurnstileHint(turnstileConfigState === 'error');
      return;
    }
    // Capture before the welcome screen unmounts the Turnstile widget.
    const capturedTsToken = turnstileTokenRef.current;
    setLoading(true);
    setError('');
    if (isDemoLogin) setDemoWelcome({ phase: 'loading' });
    else setInfo('');
    try {
      const fp = await Promise.race([
        getCachedFingerprint().catch(() => 'none'),
        new Promise<string>((r) => setTimeout(() => r('none'), 3500)),
      ]);
      const native = isNativeClient();
      // Desktop WebView: the native host owns the credentials and the vault
      // token. JavaScript only receives a token-free SessionState.
      if (!isDemoLogin && getDesktopBridge()) {
        try {
          const session = await desktopLogin(username.trim().toLowerCase(), password);
          completeDesktopSession(session);
        } catch (err) {
          const code = err instanceof DesktopBridgeError ? err.code : 'internal';
          if (code === 'otp_required') {
            setStep('otp');
            setInfo('Un code de vérification a été envoyé.');
          } else {
            setError(desktopErrorMessage(code));
            setLoginFailed(true);
            window.setTimeout(() => setLoginFailed(false), 3000);
          }
        }
        return;
      }
      // Web + Turnstile configured: require a token before hitting the API
      const tsToken = isDemoLogin ? capturedTsToken : turnstileTokenRef.current;
      if (!native && turnstileSiteKey && !tsToken) {
        // Phones (iOS Chrome/Safari) often need a tap on the widget, or a few
        // more seconds. Bring the widget into view and resume the login on
        // our own as soon as Cloudflare hands us a token.
        if (isDemoLogin) setDemoWelcome(null);
        pendingSubmitAt.current = Date.now();
        setError('La vérification Cloudflare n’a pas encore fourni de jeton. Touchez la case de vérification ci-dessous si elle s’affiche : la connexion reprendra toute seule.');
        setLoading(false);
        setTurnstileHint(true);
        window.setTimeout(() => {
          document.getElementById('cf-turnstile')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }, 0);
        return;
      }
      pendingSubmitAt.current = 0;
      if (isDemoLogin) {
        const context: DemoLoginContext = {
          fp,
          native,
          tsToken,
          retryToken: '',
          username: username.trim().toLowerCase(),
          password,
        };
        demoLoginRef.current = context;
        await runDemoLogin(context);
        return;
      }
      const res = await fetch(`${getApiBase()}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Language': uiLang,
          'X-Device-Fingerprint': fp,
          'X-Atlas-Client': native ? 'native' : 'web',
        },
        body: JSON.stringify({
          username: username.trim().toLowerCase(),
          password,
          fingerprint: fp,
          turnstile_token: native ? '' : tsToken,
          client: native ? 'native' : 'web',
        }),
      });
      const data = (await res.json().catch(() => ({}))) as LoginResponseData;
      if (!res.ok) {
        setError(resolveLoginErrorMessage(data.code, data.error, REASON_MESSAGES, 'Échec de la connexion.'));
        if (data.code === 'TURNSTILE_FAILED') {
          pendingSubmitAt.current = 0;
          setTurnstileHint(true);
          if (!turnstileSiteKey && !native) setTurnstileConfigNonce((n) => n + 1);
        }
        setLoginFailed(true);
        window.setTimeout(() => setLoginFailed(false), 3000);
        resetTurnstile();
        return;
      }
      if (data.needs_otp) {
        setStep('otp');
        setInfo(data.message || 'Un code de vérification a été envoyé.');
        return;
      }
      if (data.token) {
        setDeviceTrusted(true);
        afterToken(data, false);
        return;
      }
      setError('Réponse invalide du serveur.');
      setLoginFailed(true);
      window.setTimeout(() => setLoginFailed(false), 3000);
    } catch {
      if (isDemoLogin) {
        setDemoWelcome({ phase: 'error', error: 'Erreur réseau. Vérifiez votre connexion et réessayez.' });
      } else {
        setError('Erreur réseau. Vérifiez votre connexion et réessayez.');
        setLoginFailed(true);
        window.setTimeout(() => setLoginFailed(false), 3000);
        resetTurnstile();
      }
    } finally {
      setLoading(false);
    }
  };

  const submitOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otp.trim()) {
      setError('Veuillez saisir le code reçu par e-mail.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      if (getDesktopBridge()) {
        try {
          const session = await desktopVerifyOtp(otp.trim());
          completeDesktopSession(session);
        } catch (err) {
          const code = err instanceof DesktopBridgeError ? err.code : 'internal';
          setError(desktopErrorMessage(code));
          if (code === 'otp_required') {
            setStep('password');
            setOtp('');
          }
        }
        return;
      }
      const fp = await Promise.race([
        getCachedFingerprint().catch(() => 'none'),
        new Promise<string>((r) => setTimeout(() => r('none'), 3500)),
      ]);
      const res = await fetch(`${getApiBase()}/api/auth/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Fingerprint': fp },
        body: JSON.stringify({ username: username.trim().toLowerCase(), password, otp: otp.trim(), fingerprint: fp }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
        token?: string;
        ip?: string;
        username?: string;
        role?: string;
        display_name?: string;
        avatar_url?: string;
      };
      if (!res.ok) {
        setError((data.code && REASON_MESSAGES[data.code]) || data.error || 'Code incorrect.');
        if (data.code === 'OTP_EXPIRED' || data.code === 'OTP_NOT_REQUESTED') {
          setStep('password');
          setOtp('');
          // fallback otp cleared
        }
        return;
      }
      if (data.token) {
        setDeviceTrusted(true);
        afterToken(data, true);
      } else {
        setError('Réponse invalide du serveur.');
      }
    } catch {
      setError('Erreur réseau. Vérifiez votre connexion et réessayez.');
    } finally {
      setLoading(false);
    }
  };

  const loginWithWebAuthn = async () => {
    setLoading(true);
    setError('');
    try {
      const fp = await Promise.race([
        getCachedFingerprint().catch(() => 'none'),
        new Promise<string>((r) => setTimeout(() => r('none'), 3500)),
      ]);
      const optRes = await fetch(`${getApiBase()}/api/auth/webauthn/login/options`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Fingerprint': fp },
        body: JSON.stringify({ fingerprint: fp, username: username.trim() || undefined }),
      });
      const optData = (await optRes.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
        options?: any;
      };
      if (!optRes.ok) {
        setError((optData.code && REASON_MESSAGES[optData.code]) || optData.error || 'WebAuthn indisponible.');
        return;
      }
      const assertion = await authenticateWebAuthn(optData.options);
      const verRes = await fetch(`${getApiBase()}/api/auth/webauthn/login/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Fingerprint': fp },
        body: JSON.stringify({
          fingerprint: fp,
          credential_id: assertion.credentialId,
          challenge: assertion.challenge,
          credential: assertion.credential,
        }),
      });
      const verData = (await verRes.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
        token?: string;
      };
      if (!verRes.ok) {
        setError((verData.code && REASON_MESSAGES[verData.code]) || verData.error || 'Échec WebAuthn.');
        return;
      }
      if (verData.token) {
        afterToken(verData);
      }
    } catch (e: any) {
      setError(e?.message || 'Authentification annulée ou échouée.');
    } finally {
      setLoading(false);
    }
  };

  loginWithWebAuthnRef.current = () => { void loginWithWebAuthn(); };

  const setupWebAuthn = async (deviceType: 'platform' | 'cross-platform') => {
    setLoading(true);
    setError('');
    try {
      const fp = await Promise.race([
        getCachedFingerprint().catch(() => 'none'),
        new Promise<string>((r) => setTimeout(() => r('none'), 3500)),
      ]);
      const token = getToken();
      const optRes = await fetch(`${getApiBase()}/api/auth/webauthn/register/options`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Fingerprint': fp,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ fingerprint: fp, device_type: deviceType }),
      });
      const optData = (await optRes.json().catch(() => ({}))) as {
        error?: string;
        options?: any;
      };
      if (!optRes.ok) {
        setError(optData.error || 'Impossible de démarrer l\'enregistrement.');
        return;
      }
      const reg = await registerWebAuthn(optData.options, deviceType);
      const verRes = await fetch(`${getApiBase()}/api/auth/webauthn/register/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Fingerprint': fp,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          fingerprint: fp,
          credential_id: reg.credentialId,
          challenge: reg.challenge,
          credential: reg.credential,
          device_type: deviceType,
          transports: reg.transports,
          device_label: getDeviceLabel(),
          label: getDeviceLabel(),
          device_info: getDeviceMeta(),
        }),
      });
      const verData = (await verRes.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!verRes.ok) {
        setError(verData.error || 'Échec de l\'enregistrement.');
        return;
      }
      setStoredBiometricCredentialId(reg.credentialId);
      setHasCredentials(true);
      setOfferBioSetup(false);
      navigate(postLoginPath(), { replace: true });
    } catch (e: any) {
      setError(e?.message || 'Enregistrement annulé.');
    } finally {
      setLoading(false);
    }
  };

  const skipBioSetup = () => {
    setOfferBioSetup(false);
    navigate(postLoginPath(), { replace: true });
  };

  if (demoWelcome) {
    return (
      <div className="atlas-demo-welcome" role="status" aria-live="polite" data-demo-phase={demoWelcome.phase}>
        <div className="atlas-demo-welcome__inner">
          <AtlasLockup idle label={APP_NAME} className="atlas-demo-welcome__lockup" />
          {demoWelcome.phase === 'loading' ? (
            <>
              <AtlasLoader mode="inline" label="" size={34} className="atlas-demo-welcome__spinner" />
              <h1>Chargement du mode démo…</h1>
              <p>Préparation de votre espace de démonstration.</p>
              <div className="atlas-demo-welcome__progress" aria-hidden="true"><span /></div>
            </>
          ) : (
            <>
              <h1>Le mode démo est momentanément indisponible</h1>
              <p className="atlas-demo-welcome__error" role="alert">{demoWelcome.error}</p>
              <button type="button" className="atlas-demo-welcome__retry" onClick={retryDemoLogin} disabled={loading}>
                <FollowRefreshCw size={16} aria-hidden="true" /> Réessayer
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`atlas-login atlas-login--auth7${(isNativeClient() || isMobileLogin() || isPwaLogin()) ? ' atlas-login--phone' : ''}`}>
      <div className="atlas-login-phone-hero">
        <AtlasLockup idle label={APP_NAME} className="atlas-login-phone-lockup" />
      </div>
      {/* Form column */}
      <div className="atlas-login-card">
        <div className="atlas-login-form-wrap">
          <motion.div
            className="atlas-login-header"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: 'spring', stiffness: 260, damping: 26, bounce: 0, delay: 0.05 }}
          >
            {/* Lockup animé (soleil + « Atlas ») en SVG : toujours blanc sur la
                carte sombre, même taille quel que soit le thème. */}
            <div className="atlas-login-lockup">
              <AtlasLockup idle label={APP_NAME} className="atlas-login-lockup-svg" />
            </div>
            <h1>{chooseAfterDemo ? 'Démo terminée' : (isMobileLogin() || isPwaLogin() || isNativeClient()) ? (step === 'password' ? 'Bienvenue' : 'Vérification') : 'Bon retour'}</h1>
            <p>{(isMobileLogin() || isPwaLogin() || isNativeClient()) ? 'Connectez-vous à votre espace Atlas Commerce.' : 'Connectez-vous pour gérer stock, caisse et facturation'}</p>
          </motion.div>

          {error && !(demoConfig?.enabled && error === REASON_MESSAGES.NO_PASSWORD_CONFIGURED) && <div className="atlas-login-alert" role="alert">{error}</div>}
          {info && !error && <div className="atlas-login-info" role="status">{info}</div>}

          {chooseAfterDemo ? (
            <div className="atlas-login-form atlas-login-auth7-form">
              <p>Choisissez un compte pour vous connecter ou utilisez un autre compte.</p>
              {demoConfig?.enabled && <button type="button" className="atlas-login-submit" onClick={() => { setUsername('test'); setPassword('test'); setUsernameConfirmed(true); setChooseAfterDemo(false); setError(''); setInfo(''); }}><FollowRefreshCw size={14} aria-hidden="true" />Recommencer la démo</button>}
              {savedLoginAccounts.map(account => <button type="button" className="atlas-login-submit" key={account.username} onClick={() => { setUsername(account.username); setUsernameConfirmed(true); setChooseAfterDemo(false); setError(''); }}><FollowUserRound size={14} aria-hidden="true" />{account.display_name || account.username}</button>)}
              <button type="button" className="atlas-login-submit" onClick={() => { setUsername(''); setChooseAfterDemo(false); setError(''); }}><FollowUserRound size={14} aria-hidden="true" />Utiliser un autre compte</button>
            </div>
          ) : offerBioSetup ? (
            <div className="atlas-login-form atlas-login-auth7-form atlas-login-swap">
              <p className="atlas-login-note">
                Choisissez une méthode rapide pour les prochaines connexions. Le mot de passe reste disponible.
              </p>
              {bioAvailable && (
                <button type="button" className="atlas-login-submit" disabled={loading} onClick={() => setupWebAuthn('platform')}><FollowFingerprint size={14} aria-hidden="true" />
                  {loading ? 'Configuration…' : 'Biométrie (Face ID / Touch ID / Windows Hello)'}
                </button>
              )}
              <button type="button" className="atlas-login-secondary" disabled={loading} onClick={() => setupWebAuthn('cross-platform')}><FollowKeyRound size={14} aria-hidden="true" />
                {loading ? 'Configuration…' : 'Clé de sécurité (YubiKey, etc.)'}
              </button>
              <button type="button" className="atlas-login-ghost" disabled={loading} onClick={skipBioSetup}><TriageArrowRight size={14} aria-hidden="true" />
                Continuer avec le mot de passe uniquement
              </button>
            </div>
          ) : step === 'password' ? (
            <motion.form
              className="atlas-login-form atlas-login-auth7-form"
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: 'spring', stiffness: 240, damping: 28, bounce: 0, delay: 0.1 }}
              onSubmit={async (e) => {
                if (!usernameConfirmed) {
                  e.preventDefault();
                  if (!username.trim()) {
                    setFieldErrors((current) => ({ ...current, username: 'Identifiant requis.' }));
                    setError('Veuillez saisir votre identifiant.');
                    return;
                  }
                  setError('');
                  setUsernameConfirmed(true);
                  return;
                }
                try {
                  localStorage.setItem('atlas_remember_login', remember30 ? '1' : '0');
                } catch { /* */ }
                setLoginFailed(false);
                setLoginSuccess(false);
                try {
                  await submitPassword(e);
                } catch {
                  setLoginFailed(true);
                  window.setTimeout(() => setLoginFailed(false), 3000);
                }
              }}
            >
              {(!usernameConfirmed || (!isMobileLogin() && !isNativeClient())) && <div className="atlas-field">
                <label htmlFor="username">Identifiant</label>
                <input
                  id="username"
                  type="text"
                  className={fieldErrors.username ? 'is-error' : undefined}
                  value={username}
                  onChange={(e) => { setUsername(e.target.value); setFieldErrors((x) => ({ ...x, username: '' })); }}
                  onFocus={() => setIsTyping(true)}
                  onBlur={() => setIsTyping(false)}
                  placeholder="Votre identifiant"
                  autoFocus={!isMobileLogin() && !isNativeClient() && !isPwaLogin()}
                  autoComplete="username"
                  disabled={loading || formLocked}
                />
              </div>}
              {usernameConfirmed && <>
              {(isMobileLogin() || isNativeClient()) && <div className="atlas-login-identity">
                <span translate="no">{username}</span>
                <button type="button" onClick={() => { pendingSubmitAt.current = 0; setUsernameConfirmed(false); setPassword(''); setError(''); }} disabled={loading}>Modifier</button>
              </div>}
              <div className="atlas-field">
                <label htmlFor="password">
                  Mot de passe{deviceTrusted ? ' (appareil de confiance)' : ''}
                </label>
                <div className="atlas-password-wrap">
                  <input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    className={fieldErrors.password ? 'is-error' : undefined}
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); setFieldErrors((x) => ({ ...x, password: '' })); }}
                    onFocus={() => setIsTyping(true)}
                    onBlur={() => setIsTyping(false)}
                    placeholder="••••••••"
                    autoComplete="current-password"
                    disabled={loading || formLocked}
                  />
                  <button
                    type="button"
                    className="atlas-password-toggle"
                    aria-label={showPassword ? 'Masquer' : 'Afficher'}
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    {showPassword ? (
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>
                    ) : (
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
                    )}
                  </button>
                </div>
              </div>

              <label className="atlas-remember">
                <input
                  type="checkbox"
                  className="atlas-remember-input"
                  checked={remember30}
                  onChange={(e) => setRemember30(e.target.checked)}
                />
                <span className="atlas-remember-box" aria-hidden>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                </span>
                <span className="atlas-remember-label">Se souvenir 30 jours</span>
              </label>

              {turnstileSiteKey && shouldLoadTurnstile() ? (
                <div id="cf-turnstile" className="atlas-turnstile" aria-label="Vérification de sécurité" />
              ) : null}
              {shouldLoadTurnstile() && turnstileConfigState === 'loading' ? <p className="atlas-turnstile-hint" role="status">Chargement de la vérification de sécurité…</p> : null}
              {turnstileHint || (shouldLoadTurnstile() && turnstileConfigState === 'error') ? (
                <div className="atlas-turnstile-hint" role="status">
                  <p style={{ margin: 0 }}>
                    Si la vérification ne s’affiche pas, réessayez. Si le problème persiste, désactivez le bloqueur de contenu ou changez de réseau.
                  </p>
                  <button type="button" className="atlas-turnstile-retry" onClick={retryTurnstile}>
                    Réessayer la vérification
                  </button>
                </div>
              ) : null}

              </>}
              <button type="submit" className="atlas-login-submit" disabled={loading || formLocked}>
                <span>{loading ? 'Un instant…' : !usernameConfirmed ? 'Confirmer' : deviceTrusted ? 'Entrer dans Atlas' : 'Continuer'}</span>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
              </button>
            </motion.form>
          ) : (
            <form className="atlas-login-form" onSubmit={submitOtp}>
              <div className="atlas-field">
                <label htmlFor="otp">Code de vérification (OTP)</label>
                <input
                  id="otp"
                  name="one-time-code"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={8}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                  placeholder="Code reçu par e-mail"
                  autoFocus
                  autoComplete="one-time-code"
                  disabled={loading}
                />
              </div>
              <button type="submit" className="atlas-login-submit" disabled={loading}><FollowLogIn size={14} aria-hidden="true" />
                {loading ? 'Un instant…' : 'Entrer dans Atlas'}
              </button>
              <button
                type="button"
                className="atlas-login-ghost"
                disabled={loading}
                onClick={() => {
                  setStep('password');
                  setOtp('');
                  setError('');
                  setInfo('');
                  // fallback otp cleared
                }}
              ><TriageArrowLeft size={14} aria-hidden="true" />
                ← Retour
              </button>
            </form>
          )}

          <p className="atlas-login-hint">
            {formLocked
              ? 'Configurez ADMIN_PASSWORD dans Cloudflare Workers.'
              : deviceTrusted
                ? hasCredentials
                  ? 'Appareil de confiance · biométrie ou mot de passe.'
                  : 'Appareil de confiance : mot de passe (pas d\'OTP).'
                : step === 'password'
                  ? null
                  : 'Code valable 10 min.'}
          </p>
        </div>
        <div className="atlas-login-qr-side" aria-label="Connexion par QR">
          <LoginPcQrPanel onSuccessFlash={() => { setLoginSuccess(true); setPageExit(true); }} />
        </div>
      </div>

      <div className="atlas-login-page-foot">
        <div className="ac-login-lang notranslate" role="group" aria-label="Langue">
          {LANGS.map((l) => (
            <button key={l.code} type="button" lang={l.code} dir={l.dir} aria-pressed={uiLang === l.code} onClick={() => setLang(l.code)}>
              {l.native}
            </button>
          ))}
        </div>
        <nav className="atlas-login-foot-links" aria-label="Liens légaux et produit">
          <Link to="/privacy">Confidentialité</Link>
          <span aria-hidden>·</span>
          <Link to="/terms">Conditions</Link> · <Link to="/licenses">Licences</Link>
          <span aria-hidden>·</span>
          <Link to="/about">À propos</Link>
          <span aria-hidden>·</span>
          <a href={APP_GITHUB} target="_blank" rel="noreferrer">GitHub</a>
          <span aria-hidden>·</span>
          <Link to="/whats-new">Nouveautés</Link>
        </nav>
        <p className="atlas-login-foot-meta">
          <span>© {new Date().getFullYear()} {APP_NAME}</span>
          <span aria-hidden>·</span>
          <span>v{APP_VERSION} · {APP_BUILD_DATE}</span>
        </p>
      </div>
    </div>
  );
}
