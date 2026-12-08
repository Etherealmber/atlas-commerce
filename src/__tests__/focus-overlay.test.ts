import { describe, expect, it } from 'vitest';
import type { Location } from 'react-router-dom';
import { focusOverlayState, isFocusOverlayPath } from '../lib/focusOverlay';

const product: Location = { pathname: '/products', search: '?category=stone', hash: '#stock', key: 'product-key', state: null };

describe('focus dialog background', () => {
  it('retains the exact background location and return URL', () => {
    const first = focusOverlayState(product);
    expect(first.backgroundLocation).toBe(product);
    expect(first.settingsReturnTo).toBe('/products?category=stone#stock');
    const settings: Location = { pathname: '/settings', search: '?tab=company', hash: '', key: 'settings-key', state: first };
    const about = focusOverlayState(settings);
    expect(about.backgroundLocation).toBe(product);
    expect(about.settingsReturnTo).toBe(first.settingsReturnTo);
  });
  it('recognizes only the intended focus routes', () => {
    expect(['/settings', '/settings/profile', '/about', '/whats-new', '/privacy', '/terms', '/licenses'].every(isFocusOverlayPath)).toBe(true);
    expect(['/products', '/settings-other', '/about-us', '/privacy-policy'].some(isFocusOverlayPath)).toBe(false);
  });
});
