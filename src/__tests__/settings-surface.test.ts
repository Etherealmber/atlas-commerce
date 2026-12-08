// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import SettingsSurface from '../components/SettingsSurface';

describe('desktop settings surface', () => {
  it('renders a labelled dialog with a route-backed close link', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    const host = document.createElement('div'); host.id = 'root'; document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/settings'] }, createElement(SettingsSurface, null, createElement('p', null, 'Settings content')))));
      const panel = host.querySelector('[role="dialog"][data-settings-surface]');
      expect(panel?.getAttribute('aria-modal')).toBe('true');
      expect(panel?.textContent).toContain('Settings content');
      expect(panel?.querySelector('a[aria-label="Fermer les paramètres"]')?.getAttribute('href')).toBe('/dashboard');
    } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
  });
});
