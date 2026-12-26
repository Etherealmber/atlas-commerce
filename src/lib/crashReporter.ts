/**
 * v260 — Crash reporting (docs/reports-github.md).
 *
 * Fire-and-forget: window errors, unhandled promise rejections and React
 * ErrorBoundary crashes are POSTed to /api/crash-reports (public endpoint,
 * rate-limited + sanitized server-side). The worker queues them in D1 and —
 * when the owner configured a GitHub token — turns each unique crash into a
 * deduplicated issue in the project repo.
 *
 * Rules: never throw, never block the UI, max 5 reports per session,
 * same message+frame deduped client-side, network noise ignored.
 */
import { getApiBase, isNativeApp } from '../config';
import { isLoggedIn } from '../auth';
import { APP_VERSION } from '../version';
import { emitIssueReport } from './issueReport';
import { isStrictOfflineMode } from './offlineMode';

const MAX_PER_SESSION = 5;
let sent = 0;
const seen = new Set<string>();

const EXTENSION_RE = /(chrome|moz|safari(-web)?|ms-browser)-extension:\/\//i;

/** Errors thrown by browser extensions (password managers, translators…) are
 *  not Atlas bugs: skip them when every stack frame / the source is an extension. */
export function isExtensionNoise(stack: string, filename = ''): boolean {
  if (filename && EXTENSION_RE.test(filename)) return true;
  const frames = String(stack || '').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('at ') || l.includes('@'));
  return frames.length > 0 && frames.every((l) => EXTENSION_RE.test(l));
}

/** Only skip errors proven to originate from these third-party telemetry scripts. */
export function isThirdPartyTelemetryNoise(filename: string): boolean {
  try {
    const url = new URL(filename, typeof location !== 'undefined' ? location.origin : 'https://invalid.example');
    return (url.hostname === 'static.cloudflareinsights.com' && url.pathname.startsWith('/beacon.min.js')) ||
      (typeof location !== 'undefined' && url.origin === location.origin && url.pathname === '/cdn-cgi/zaraz/s.js');
  } catch { return false; }
}

export function reportCrash(err: unknown, ctx: { route?: string; componentStack?: string } = {}): void {
  try {
    // Never send crash reports over the network in strict offline mode.
    if (isStrictOfflineMode()) return;
    // A challenge may be opened in an already logged-in system browser. Never
    // export its errors/stacks: they could contain provider or request data.
    if (typeof location !== 'undefined' && location.pathname === '/login/desktop-challenge') return;
    // v0.7.4 — aucun rapport de bug pour les visiteurs non connectés (pages publiques, accueil, desktop…).
    if (!isLoggedIn()) return;
    if (sent >= MAX_PER_SESSION) return;
    const e = err instanceof Error ? err : new Error(String(err ?? 'Erreur inconnue'));
    if (isExtensionNoise(e.stack || '')) return;
    const message = (e.message || 'Erreur inconnue').slice(0, 400);
    const firstFrame =
      (e.stack || '').split('\n').map((l) => l.trim()).find((l) => l.startsWith('at ')) || '';
    const key = `${message}|${firstFrame}`;
    if (seen.has(key)) return;
    seen.add(key);
    sent += 1;
    try {
      emitIssueReport({
        route: ctx.route || (typeof location !== 'undefined' ? location.pathname : ''),
        errorCode: (e as { code?: unknown }).code,
        summary: message,
      });
    } catch { /* never throw from the reporter */ }
    const payload = JSON.stringify({
      message,
      stack: (e.stack || '').slice(0, 4000),
      componentStack: (ctx.componentStack || '').slice(0, 2000),
      route: ctx.route || (typeof location !== 'undefined' ? location.pathname : ''),
      version: APP_VERSION,
      ua: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      // Web app (desktop or phone browser) → issues go to the web repo; a
      // Capacitor / native Android shell reports with platform « android ».
      platform: isNativeApp() ? 'android' : 'web',
    });
    const url = `${getApiBase()}/api/crash-reports`;
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => {
      try {
        navigator.sendBeacon(url, new Blob([payload], { type: 'application/json' }));
      } catch {
        /* abandon — reporting must never make things worse */
      }
    });
  } catch {
    /* never throw from the reporter */
  }
}

export function installCrashReporting(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('error', (ev) => {
    if (isExtensionNoise('', String(ev.filename || '')) || isThirdPartyTelemetryNoise(String(ev.filename || ''))) return;
    reportCrash(ev.error instanceof Error ? ev.error : new Error(String(ev.message || 'Erreur globale')), {
      route: typeof location !== 'undefined' ? location.pathname : '',
    });
  });
  window.addEventListener('unhandledrejection', (ev: PromiseRejectionEvent) => {
    const r = ev.reason;
    const msg = r instanceof Error ? r.message : String(r ?? '');
    // Network noise is already surfaced by the ErrorBoundary UX — don't spam.
    if (/failed to fetch|networkerror|load failed|net::/i.test(msg)) return;
    reportCrash(r instanceof Error ? r : new Error(`Promise rejetée : ${msg.slice(0, 300)}`));
  });
}
