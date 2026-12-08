import type { Location } from 'react-router-dom';

export function isFocusOverlayPath(path: string): boolean {
  return path === '/settings' || path.startsWith('/settings/') || path === '/about' || path === '/whats-new' || path === '/privacy' || path === '/terms' || path === '/licenses';
}

/** Carry the original page through changes between sections of the overlay. */
export function focusOverlayState(location: Location) {
  const previous = (location.state as { backgroundLocation?: Location } | null)?.backgroundLocation;
  const backgroundLocation = previous && !isFocusOverlayPath(previous.pathname) ? previous : location;
  return { backgroundLocation, settingsReturnTo: backgroundLocation.pathname + backgroundLocation.search + backgroundLocation.hash };
}
