/**
 * Web-core side of the `atlas-native-state` / `atlas-native-invoke` contract.
 *
 * The native Rust shell used to scrape `.top-page-actions` DOM nodes to learn
 * which route actions exist. This module makes the web core the authoritative
 * source: it dispatches `atlas-native-state` with the full shell state (path,
 * theme, nav, page actions, prefs, …) and handles `atlas-native-invoke` by
 * running the matching page action.
 *
 * Every helper is browser-safe: in a normal browser the functions are no-ops
 * or dispatch events that nothing listens to, and they never touch credentials.
 */

export type NativePageAction = {
  id: string;
  label: string;
  primary: boolean;
};

export type NativeShellState = {
  path: string;
  theme: 'light' | 'dark';
  name: string;
  role: string;
  username: string;
  lang: string;
  nav: { path: string; label: string }[];
  actions: NativePageAction[];
  authenticated: boolean;
  prefs: { compactTabs: boolean; wheelCyclesTabs: boolean; newTab: string };
};

let pageActionElements = new Map<string, HTMLElement>();
let installed = false;
let lastStateText = '';
let dismissingPopovers = false;

function readShellPrefs(): NativeShellState['prefs'] {
  const fallback = { compactTabs: false, wheelCyclesTabs: true, newTab: 'dashboard' };
  try {
    const raw = JSON.parse(localStorage.getItem('atlas-shell-preferences-v1') || '{}');
    return {
      compactTabs: raw?.compactTabs === true,
      wheelCyclesTabs: raw?.wheelCyclesTabs !== false,
      newTab: ['dashboard', 'products', 'settings'].includes(raw?.newTab) ? raw.newTab : fallback.newTab,
    };
  } catch {
    return fallback;
  }
}

export function isNativeShellStateAvailable(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

export function registerPageAction(id: string, element: HTMLElement | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (element) pageActionElements.set(id, element);
    else pageActionElements.delete(id);
  } catch { /* ignore */ }
}

export function getPageActionElement(id: string): HTMLElement | null {
  try {
    return pageActionElements.get(id) || null;
  } catch {
    return null;
  }
}

export function invokePageAction(id: string): void {
  try {
    if (typeof window === 'undefined') return;
    const api = (window as unknown as { __atlasNativeShell?: { invoke?: (id: string) => unknown } }).__atlasNativeShell;
    if (api && typeof api.invoke === 'function') {
      Promise.resolve(api.invoke(id)).catch(() => {});
      return;
    }
    window.dispatchEvent(new CustomEvent('atlas-native-invoke', { detail: { id } }));
    const element = pageActionElements.get(id);
    if (element && !(element as HTMLButtonElement).disabled) element.click();
  } catch { /* best effort */ }
}

export function dismissNativeWebPopovers(): void {
  try {
    if (dismissingPopovers) return;
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    dismissingPopovers = true;
    window.dispatchEvent(new Event('atlas-search-close'));
    for (const selector of ['.ac-topbar-menu-backdrop', '.ac-lang-backdrop']) {
      const backdrop = document.querySelector(selector);
      if (backdrop instanceof HTMLElement && backdrop.offsetParent !== null) backdrop.click();
    }
    const modifiers = { bubbles: true, cancelable: true, clientX: 0, clientY: 0, button: 0 };
    document.dispatchEvent(new MouseEvent('mousedown', modifiers));
    window.dispatchEvent(new PointerEvent('pointerdown', { ...modifiers, pointerType: 'mouse', isPrimary: true }));
  } catch { /* best effort */ }
  finally { dismissingPopovers = false; }
}

export function reportNativeState(): NativeShellState | null {
  try {
    if (typeof window === 'undefined' || typeof document === 'undefined') return null;
    if (document.visibilityState === 'hidden') return null;
    const root = document.documentElement;
    const currentPath = (location.pathname || '/') + (location.search || '');
    const name = (localStorage.getItem('stock_display_name') || localStorage.getItem('stock_auth_user') || '').trim();
    const authenticated =
      !!document.querySelector('.ac-topbar-user-btn') || !!localStorage.getItem('stock_auth_user');
    const rawLang = (localStorage.getItem('atlas_lang') || root.getAttribute('lang') || root.dataset.lang || 'fr').toLowerCase();
    const lang = ['fr', 'en', 'ar'].includes(rawLang) ? rawLang : 'fr';

    const nav: { path: string; label: string }[] = [];
    const seenPaths = new Set<string>();
    for (const link of document.querySelectorAll('.ac-sidebar nav a[href]')) {
      const path = link.getAttribute('href') || '';
      if (!path.startsWith('/') || path.startsWith('//') || seenPaths.has(path) || nav.length >= 24) continue;
      const label = (link.querySelector('.nav-label')?.textContent || link.getAttribute('aria-label') || link.textContent || '').trim().slice(0, 60);
      if (!label) continue;
      seenPaths.add(path);
      nav.push({ path, label });
    }

    const actions: NativePageAction[] = [];
    const actionEls = new Map<string, HTMLElement>();
    for (const element of document.querySelectorAll('.top-page-actions button, .top-page-actions a')) {
      if (!(element instanceof HTMLElement) || element.offsetParent === null) continue;
      const label = (element.getAttribute('title') || element.getAttribute('aria-label') || element.textContent || '').replace(/\s+/g, ' ').trim();
      if (!label || label === '…' || label === '...' || /…$|\.\.\.$/.test(label) || label.length > 80) continue;
      // Never report long/truncated form labels (e.g. inputs' submit text).
      if (element instanceof HTMLButtonElement && element.type === 'submit' && label.length > 40) continue;
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'action';
      const id = `${currentPath}::${slug}::${actions.length}`;
      const primary =
        element.classList.contains('primary') ||
        /(^|\s)primary(\s|$)|Ajouter|Créer|Nouveau|Nouvelle|Exécuter/i.test(`${element.className} ${label}`);
      actionEls.set(id, element);
      actions.push({ id, label: label.slice(0, 60), primary });
      if (actions.length >= 4) break;
    }
    pageActionElements = actionEls;

    const state: NativeShellState = {
      path: currentPath,
      theme: root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light',
      name: name.slice(0, 120),
      role: (localStorage.getItem('stock_role') || '').trim().slice(0, 60),
      username: (localStorage.getItem('stock_auth_user') || '').trim().slice(0, 120),
      lang,
      nav,
      actions,
      authenticated,
      prefs: readShellPrefs(),
    };

    const text = JSON.stringify(state);
    if (text === lastStateText) return state;
    lastStateText = text;

    // Authoritative web-core contract: native shell (or any listener) can use this
    // instead of scraping the DOM.
    window.dispatchEvent(new CustomEvent('atlas-native-state', { detail: state }));

    // Keep the legacy HTTP reporter for the desktop host's injected shell_state.js
    // compatibility layer; it is best-effort and never carries credentials.
    try {
      fetch('/__atlas/shell-state', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: text,
      }).catch(() => {});
    } catch { /* ignore */ }

    return state;
  } catch {
    return null;
  }
}

export function installNativeShellState(): void {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') return;
  installed = true;

  // Expose the invoke entry point the Rust host calls.
  (window as unknown as { __atlasInvokePageAction?: (id: string) => void }).__atlasInvokePageAction = invokePageAction;
  (window as unknown as { __atlasDismissWebPopovers?: () => void }).__atlasDismissWebPopovers = dismissNativeWebPopovers;

  // Handle native invoke requests coming from the host (or tests).
  window.addEventListener('atlas-native-invoke', (event: Event) => {
    const id = (event as CustomEvent)?.detail?.id;
    if (typeof id === 'string' && id) {
      const el = pageActionElements.get(id);
      if (el && !(el as HTMLButtonElement).disabled) el.click();
    }
  });

  // Multi-window / split-tab safety: dismiss popovers on blur, visibility change,
  // route change, Escape and outside click.
  let lastPath = location.pathname + location.search;
  window.addEventListener('blur', dismissNativeWebPopovers);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') dismissNativeWebPopovers();
    else reportNativeState();
  });
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') dismissNativeWebPopovers();
  };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', (event) => {
    if (dismissingPopovers) return;
    const target = event.target as Node | null;
    if (target && (target as Element).closest?.('.ac-topbar-menu, .ac-lang-menu, .modal-overlay, .ac-row-menu, .ac-topbar-menu-backdrop, .ac-lang-backdrop')) return;
    // Outside click: dismiss any open popover/menu.
    dismissingPopovers = true;
    try { dismissNativeWebPopovers(); } catch { /* ignore */ }
    finally { dismissingPopovers = false; }
  }, true);
  window.addEventListener('popstate', () => {
    if (location.pathname + location.search !== lastPath) {
      dismissNativeWebPopovers();
      lastPath = location.pathname + location.search;
    }
    reportNativeState();
  });
  // Route changes via React Router are observed through a MutationObserver on
  // document title / body data; fall back to interval reporting.
  window.setInterval(() => {
    const current = location.pathname + location.search;
    if (current !== lastPath) {
      dismissNativeWebPopovers();
      lastPath = current;
    }
    reportNativeState();
  }, 1000);

  // Initial report.
  reportNativeState();
}
