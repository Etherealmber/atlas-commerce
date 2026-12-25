/**
 * TypeScript-owned boot screen for the web core (browser and desktop WebView).
 *
 * It shows the real Atlas sunburst asset and the exact label « Atlas Commerce »
 * while the React app mounts, then dismisses itself as soon as #root renders or
 * after a bounded timeout. It never stores data and never waits on the desktop
 * bridge. Animation uses only transform and opacity; reduced motion is respected.
 */

export const BOOT_SCREEN_ID = 'atlas-boot-screen';
export const BOOT_SCREEN_TEXT = 'Atlas Commerce';
export const BOOT_SCREEN_MAX_MS = 8000;

const STYLE_ID = 'atlas-boot-screen-style';

const BOOT_SCREEN_CSS = `
#${BOOT_SCREEN_ID} {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  background: var(--ac-bg, var(--boot-bg));
  color: var(--ac-ink, var(--boot-fg));
  font-family: inherit;
  opacity: 1;
  transition: opacity 0.18s ease;
}
#${BOOT_SCREEN_ID}.is-hiding { opacity: 0; pointer-events: none; }
#${BOOT_SCREEN_ID} .atlas-boot-screen__logo-wrap {
  position: relative;
  width: 72px;
  height: 72px;
  display: grid;
  place-items: center;
}
#${BOOT_SCREEN_ID} .atlas-boot-screen__logo {
  width: 64px;
  height: 64px;
  object-fit: contain;
  transform-origin: 50% 50%;
  animation: atlas-boot-spin 1.8s linear infinite;
  will-change: transform;
}
#${BOOT_SCREEN_ID} .atlas-boot-screen__logo--dark { display: none; }
html[data-theme="dark"] #${BOOT_SCREEN_ID} .atlas-boot-screen__logo--light,
html.theme-dark #${BOOT_SCREEN_ID} .atlas-boot-screen__logo--light { display: none; }
html[data-theme="dark"] #${BOOT_SCREEN_ID} .atlas-boot-screen__logo--dark,
html.theme-dark #${BOOT_SCREEN_ID} .atlas-boot-screen__logo--dark { display: block; }
@media (prefers-color-scheme: dark) {
  html:not([data-theme]) #${BOOT_SCREEN_ID} .atlas-boot-screen__logo--light { display: none; }
  html:not([data-theme]) #${BOOT_SCREEN_ID} .atlas-boot-screen__logo--dark { display: block; }
}
#${BOOT_SCREEN_ID} .atlas-boot-screen__label {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.02em;
  animation: atlas-boot-pulse 1.6s ease-in-out infinite;
  will-change: opacity;
}
@keyframes atlas-boot-spin {
  to { transform: rotate(360deg); }
}
@keyframes atlas-boot-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.55; }
}
@media (prefers-reduced-motion: reduce) {
  #${BOOT_SCREEN_ID} .atlas-boot-screen__logo,
  #${BOOT_SCREEN_ID} .atlas-boot-screen__label {
    animation: none !important;
  }
  #${BOOT_SCREEN_ID} { transition: none; }
}
`;

let installed = false;
let dismissTimer: number | null = null;
let observer: MutationObserver | null = null;
let dismissHandler: (() => void) | null = null;

function ensureStyle(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = BOOT_SCREEN_CSS;
  document.head.appendChild(style);
}

function makeLogo(src: string, modifier: 'light' | 'dark'): HTMLImageElement {
  const img = document.createElement('img');
  img.className = `atlas-boot-screen__logo atlas-boot-screen__logo--${modifier}`;
  img.src = src;
  img.alt = '';
  img.draggable = false;
  img.decoding = 'async';
  img.setAttribute('aria-hidden', 'true');
  return img;
}

/** Remove the boot screen immediately if it is still present. */
export function dismissBootScreen(): void {
  if (typeof document === 'undefined') return;
  if (dismissTimer != null) {
    window.clearTimeout(dismissTimer);
    dismissTimer = null;
  }
  observer?.disconnect();
  observer = null;
  installed = false;
  dismissHandler = null;
  const screen = document.getElementById(BOOT_SCREEN_ID);
  if (!screen) return;
  screen.classList.add('is-hiding');
  window.setTimeout(() => screen.remove(), 180);
}

/**
 * Install the boot screen before React mounts. Safe to call more than once.
 * Returns the dismiss function.
 */
export function installBootScreen(options: { maxDurationMs?: number } = {}): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined;
  if (installed) return dismissHandler || dismissBootScreen;
  installed = true;
  dismissHandler = dismissBootScreen;
  ensureStyle();

  let screen = document.getElementById(BOOT_SCREEN_ID);
  if (!screen) {
    screen = document.createElement('div');
    screen.id = BOOT_SCREEN_ID;
    screen.className = 'atlas-boot-screen';
    screen.setAttribute('role', 'status');
    screen.setAttribute('aria-live', 'polite');
    screen.setAttribute('aria-label', 'Chargement d’Atlas Commerce');

    const logoWrap = document.createElement('div');
    logoWrap.className = 'atlas-boot-screen__logo-wrap';
    logoWrap.appendChild(makeLogo('/atlas-icon-light.png', 'light'));
    logoWrap.appendChild(makeLogo('/atlas-icon-dark.png', 'dark'));

    const label = document.createElement('span');
    label.className = 'atlas-boot-screen__label';
    label.textContent = BOOT_SCREEN_TEXT;

    screen.appendChild(logoWrap);
    screen.appendChild(label);
    document.body.appendChild(screen);
  }

  const root = document.getElementById('root');
  const hideWhenReady = () => {
    if (!root || root.children.length > 0) dismissBootScreen();
  };
  if (root) {
    observer = new MutationObserver(hideWhenReady);
    observer.observe(root, { childList: true });
    requestAnimationFrame(hideWhenReady);
  }

  const maxDurationMs = options.maxDurationMs ?? BOOT_SCREEN_MAX_MS;
  dismissTimer = window.setTimeout(() => dismissBootScreen(), maxDurationMs);
  return dismissBootScreen;
}
