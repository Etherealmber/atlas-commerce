/**
 * Sanitized diagnostic payload for future web-backend auto-crash / bug
 * reporting. Only bounded, non-secret values leave the page:
 *   { route, errorCode, webCoreVersion, summary }
 *
 * Never includes tokens, OTPs, passwords, vault keys, query strings, headers
 * or raw stack frames. Listeners (desktop host, backend reporter) consume the
 * `atlas-issue-report` CustomEvent or `window.__atlasLastIssueReport`.
 */
import { APP_VERSION } from '../version';

export type IssueReportPayload = {
  route: string;
  errorCode: string;
  webCoreVersion: string;
  summary: string;
};

export type IssueReportInput = {
  route?: unknown;
  errorCode?: unknown;
  summary?: unknown;
};

const ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const MAX_ROUTE = 180;
const MAX_SUMMARY = 240;

const SECRET_PATTERNS: RegExp[] = [
  /bearer\s+[a-z0-9._~+/=-]+/gi,
  /\b(?:access_?token|refresh_?token|id_?token|auth_?token|token|password|passwd|otp|secret|api[_-]?key|authorization|cookie)\s*[:=]\s*[^\s,;]+/gi,
  /\beyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+\b/gi,
  /\bsk_[a-z0-9]{8,}\b/gi,
  /\b\d{6,8}\b/g,
];

/** Strip query/hash and anything that looks like a secret from a route. */
export function sanitizeRoute(route: unknown): string {
  let value = typeof route === 'string' && route.trim() ? route.trim() : '';
  if (!value && typeof location !== 'undefined') value = location.pathname || '/';
  try {
    if (/^https?:\/\//i.test(value)) {
      const url = new URL(value);
      value = url.pathname || '/';
    }
  } catch {
    /* keep raw */
  }
  value = value.split(/[?#]/)[0] || '/';
  value = value.replace(/[^A-Za-z0-9/_.:-]/g, '');
  if (!value.startsWith('/')) value = `/${value}`;
  return value.slice(0, MAX_ROUTE) || '/';
}

export function sanitizeErrorCode(code: unknown): string {
  const value = typeof code === 'string' ? code.trim() : '';
  return ERROR_CODE_RE.test(value) ? value : 'UNKNOWN_ERROR';
}

export function sanitizeSummary(summary: unknown): string {
  let value = typeof summary === 'string' ? summary : summary == null ? '' : String(summary);
  for (const pattern of SECRET_PATTERNS) value = value.replace(pattern, '[redacted]');
  value = value.replace(/\s+/g, ' ').trim();
  return value.slice(0, MAX_SUMMARY);
}

export function buildIssueReportPayload(input: IssueReportInput = {}): IssueReportPayload {
  const errorCode =
    input.errorCode !== undefined
      ? sanitizeErrorCode(input.errorCode)
      : extractErrorCode(input.summary);
  const summary = sanitizeSummary(input.summary);
  return {
    route: sanitizeRoute(input.route),
    errorCode,
    webCoreVersion: APP_VERSION,
    summary: summary || 'Erreur sans message',
  };
}

function extractErrorCode(summary: unknown): string {
  const text = typeof summary === 'string' ? summary : '';
  const match = text.match(/\b[A-Z][A-Z0-9_]{2,63}\b/);
  return match ? sanitizeErrorCode(match[0]) : 'UNKNOWN_ERROR';
}

/** Build, sanitize and broadcast the payload. Returns null outside a browser. */
export function emitIssueReport(input: IssueReportInput = {}): IssueReportPayload | null {
  if (typeof window === 'undefined') return null;
  const payload = buildIssueReportPayload(input);
  try {
    (window as unknown as { __atlasLastIssueReport?: IssueReportPayload }).__atlasLastIssueReport =
      payload;
    window.dispatchEvent(new CustomEvent('atlas-issue-report', { detail: payload }));
  } catch {
    /* reporting must never throw */
  }
  return payload;
}

/** Expose a host-callable entry point. */
export function installIssueReportBridge(): void {
  if (typeof window === 'undefined') return;
  (window as unknown as {
    __atlasReportIssue?: (input?: IssueReportInput) => IssueReportPayload | null;
  }).__atlasReportIssue = emitIssueReport;
}
