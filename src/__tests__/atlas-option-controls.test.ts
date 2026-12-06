// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import Settings from '../pages/Settings';
import { api } from '../api';

// happy-dom cannot reliably cancel the save-button animation during unmount.
vi.mock('../components/ui/SaveToggle', () => ({ SaveToggle: () => null }));

it('keeps attendance settings as separately labelled, operable switches', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.setItem('stock_role', 'owner');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, data: {} })));
  vi.spyOn(api, 'getSettings').mockResolvedValue({ data: { attendance_enabled: 0, attendance_pay_use_presence: 1, attendance_minute_deduct: 0 } } as any);
  vi.spyOn(api, 'getMe').mockResolvedValue({ data: { is_owner: true, role: 'owner' } } as any);
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/settings?tab=attendance'] }, createElement(Settings))));
    const switches = host.querySelectorAll<HTMLInputElement>('input.atlas-switch[role="switch"]');
    expect(switches).toHaveLength(3);
    expect(switches[0].checked).toBe(false); expect(switches[1].checked).toBe(true);
    expect(switches[1].labels?.[0].textContent).toContain('Paie liée à la présence');
    expect(switches[1].getAttribute('aria-describedby')).toBe('attendance-pay-description');
    await act(async () => switches[0].click());
    expect(switches[0].checked).toBe(true);
    await act(async () => switches[1].click());
    expect(switches[1].checked).toBe(false);
  } finally {
    await act(async () => root.unmount()); host.remove(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  }
});

it('styles switches, checkbox and login states in both themes without legacy pseudo-elements', () => {
  const css = readFileSync('src/styles/controls.css', 'utf8');
  expect(css).toContain('input.atlas-switch[type="checkbox"][role="switch"]');
  expect(css).toMatch(/\.atlas-switch[^{}]*::before\s*\{[^}]*content: '' !important;\s*display: block !important;/);
  expect(css).toContain('input[type="checkbox"]:not([role="switch"])');
  expect(css).toContain('::after { content: none !important; display: none !important; }');
  expect(css).toContain('html[data-theme="dark"] body .atlas-settings-switch-row');
  expect(css).toContain('.atlas-remember-input:focus-visible + .atlas-remember-box');
  expect(css).toContain('prefers-reduced-motion: reduce');
});

it('renders PDF options as labelled settings switches and preserves their defaults', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.setItem('stock_role', 'owner');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, data: {} })));
  vi.spyOn(api, 'getSettings').mockResolvedValue({ data: {} } as any);
  vi.spyOn(api, 'getMe').mockResolvedValue({ data: { is_owner: true, role: 'owner' } } as any);
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/settings?tab=documents'] }, createElement(Settings))));
    const switches = [...host.querySelectorAll<HTMLInputElement>('.atlas-settings-switch-row input[role="switch"]')];
    expect(switches).toHaveLength(6);
    expect(switches.map(s => s.checked)).toEqual([true, true, false, true, true, true]);
    expect(switches[0].labels?.[0].textContent).toContain('Afficher le logo');
    await act(async () => switches[0].click());
    expect(switches[0].checked).toBe(false);
  } finally {
    await act(async () => root.unmount()); host.remove(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  }
});

it('keeps the month picker named without a visible label and sizes exports with it', () => {
  const source = readFileSync('src/pages/Settings.tsx', 'utf8');
  const group = source.slice(source.indexOf('<div className="settings-month-pack-actions">'), source.indexOf('{monthPackError ?', source.indexOf('<div className="settings-month-pack-actions">')));
  expect(group).toContain('aria-label="Mois du pack mensuel"');
  expect(group).not.toContain('<label>Mois</label>');
  const css = readFileSync('src/styles/controls.css', 'utf8');
  expect(css).toMatch(/settings-month-pack-actions > button[^{}]*\{[^}]*height: 50px !important/s);
});
