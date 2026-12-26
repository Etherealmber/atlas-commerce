/**
 * Non-secret busy-work snapshot for the desktop host (silent updates).
 *
 * The Rust shell asks whether it is safe to apply an update / restart without
 * interrupting unfinished work. This module never reads or exposes credentials,
 * tokens, user data or sheet content — only bounded reason codes derived from
 * the in-memory registry and the DOM structure (open dialogs, dirty forms).
 *
 * Contract (browser-safe no-ops when the host is absent):
 *   - `window.__atlasGetBusyState()` returns the current snapshot synchronously.
 *   - `atlas-busy-state` CustomEvent is dispatched whenever the snapshot changes.
 *   - `atlas-busy-query` CustomEvent is answered with the current snapshot.
 *   - `<html data-atlas-busy="true|false">` mirrors the busy flag for CSS/host.
 */

export type BusyReason =
  | 'unsaved-edits'
  | 'open-dialog'
  | 'agent-stream'
  | 'pending-transfer'
  | 'pending-sync';

export type DesktopBusyState = {
  version: 1;
  busy: boolean;
  reasons: BusyReason[];
};

type RegistryKind = 'agent-stream' | 'pending-transfer' | 'pending-sync';

const counts: Record<RegistryKind, number> = {
  'agent-stream': 0,
  'pending-transfer': 0,
  'pending-sync': 0,
};

let installed = false;
let lastText = '';

const DIALOG_SELECTOR =
  '.modal, .modal-card, .ia-modal, [role="dialog"]:not(.ac-dp-pop):not([data-settings-surface])';

/** Register an in-flight work item; call the returned release function when done. */
export function beginBusyWork(kind: RegistryKind): () => void {
  counts[kind] += 1;
  reportDesktopBusyState();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    counts[kind] = Math.max(0, counts[kind] - 1);
    reportDesktopBusyState();
  };
}

function dialogOpen(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    return Array.from(document.querySelectorAll<HTMLElement>(DIALOG_SELECTOR)).some(
      (el) => el.isConnected && el.getClientRects().length > 0,
    );
  } catch {
    return false;
  }
}

function unsavedEditsOpen(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    return !!document.querySelector('[data-ac-dirty], .ac-guard-confirm');
  } catch {
    return false;
  }
}

export function getDesktopBusyState(): DesktopBusyState {
  const reasons: BusyReason[] = [];
  if (unsavedEditsOpen()) reasons.push('unsaved-edits');
  if (dialogOpen()) reasons.push('open-dialog');
  if (counts['agent-stream'] > 0) reasons.push('agent-stream');
  if (counts['pending-transfer'] > 0) reasons.push('pending-transfer');
  if (counts['pending-sync'] > 0) reasons.push('pending-sync');
  return { version: 1, busy: reasons.length > 0, reasons };
}

export function reportDesktopBusyState(): DesktopBusyState {
  const state = getDesktopBusyState();
  try {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-atlas-busy', state.busy ? 'true' : 'false');
    }
    const text = JSON.stringify(state);
    if (text === lastText) return state;
    lastText = text;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('atlas-busy-state', { detail: state }));
    }
  } catch {
    /* best effort */
  }
  return state;
}

export function installDesktopBusyState(): void {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') return;
  installed = true;

  (window as unknown as { __atlasGetBusyState?: () => DesktopBusyState }).__atlasGetBusyState =
    getDesktopBusyState;

  window.addEventListener('atlas-busy-query', () => {
    reportDesktopBusyState();
  });

  // Dialogs / dirty attributes change without a React call site: observe the
  // DOM (cheap, coalesced through requestAnimationFrame) to keep the snapshot fresh.
  try {
    let scheduled = false;
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      const run = () => {
        scheduled = false;
        reportDesktopBusyState();
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
      else window.setTimeout(run, 50);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-ac-dirty', 'class', 'style', 'open'],
    });
    window.addEventListener('atlas-busy-query', schedule);
  } catch {
    /* ignore */
  }

  reportDesktopBusyState();
}
