// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import BackupRestoreScope, { isSupportedAbk, restoreScopeExplanation, restoreScopeOption } from '../components/settings/BackupRestoreScope';

it('requires explicit opt-in and discloses that accounts, security, audit and R2 are not restored', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  function Fixture() {
    const [value, setValue] = useState(false);
    return React.createElement(BackupRestoreScope, { checked: value, disabled: false, onChange: setValue });
  }
  try {
    await act(async () => root.render(React.createElement(Fixture)));
    const input = host.querySelector('input')!;
    expect(input.checked).toBe(false);
    expect(restoreScopeOption(false)).toEqual({});
    expect(host.textContent).toContain('sera refusée');
    await act(async () => input.click());
    expect(input.checked).toBe(true);
    expect(restoreScopeOption(true)).toEqual({ scope: 'business_preserving_security' });
    expect(host.textContent).toContain('Restauration partielle');
    expect(host.textContent).toContain('comptes');
    expect(host.textContent).toContain('journaux');
    expect(restoreScopeExplanation(true)).toContain('objets R2 ne sont pas restaurés');
    await act(async () => root.render(React.createElement(BackupRestoreScope, { checked: true, disabled: true, onChange: vi.fn() })));
    expect(host.querySelector('input')!.disabled).toBe(true);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
afterEach(() => { document.body.innerHTML = ''; });

it('accepts encrypted ABK1 and ABK2 headers but not truncated or invalid files', () => {
  for (const version of [0x31, 0x32]) expect(isSupportedAbk(new Uint8Array([0x41, 0x42, 0x4b, version, ...Array.from({ length: 13 }, () => 0)]))).toBe(true);
  expect(isSupportedAbk(new Uint8Array([0x41, 0x42, 0x4b, 0x32]))).toBe(false);
  expect(isSupportedAbk(new Uint8Array([0x41, 0x42, 0x4b, 0x33, ...Array.from({ length: 13 }, () => 0)]))).toBe(false);
});

it('uses the same explicit scope and confirmation for R2 and file restore requests', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync('src/pages/Settings.tsx', 'utf8');
  expect(source).toContain('key: selectedBackupKey, ...restoreScopeOption(restoreBusinessOnly)');
  expect(source).toContain('Object.assign(body, restoreScopeOption(restoreBusinessOnly))');
  expect(source.match(/restoreScopeExplanation\(restoreBusinessOnly\)/g)).toHaveLength(2);
  expect(source).toContain('isSupportedAbk(u8)');
});
