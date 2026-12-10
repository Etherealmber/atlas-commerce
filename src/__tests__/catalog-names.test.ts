// @vitest-environment happy-dom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import CatalogNames, { type CatalogNamesValue } from '../components/settings/CatalogNames';
import { api } from '../api';
import * as crashReporter from '../lib/crashReporter';

it.each(['category', 'unit'] as const)('translates %s one language at a time and displays progress', async kind => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  let resolveFirst!: (v: any) => void; let resolveSecond!: (v: any) => void;
  const spy = vi.spyOn(api, 'translateCatalogNames')
    .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve; }));
  function Harness() {
    const [names, setNames] = useState<CatalogNamesValue>({ fr: 'Carrelage', en: '', ar: '' });
    return createElement(CatalogNames, { kind, value: names, onChange: setNames, disabled: false });
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => host.querySelector('button')!.click());
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ language: 'fr', target: 'en', name: 'Carrelage' });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('anglais');
    await act(async () => resolveFirst({ data: { target: 'en', name: 'Tile' } }));
    expect(host.querySelector<HTMLInputElement>(`#${kind}-name-en`)!.value).toBe('Tile');
    expect(host.querySelector('[role="status"]')?.textContent).toContain('arabe');
    expect(spy).toHaveBeenCalledTimes(2);
    await act(async () => resolveSecond({ data: { target: 'ar', name: 'بلاط' } }));
    expect(host.querySelector<HTMLInputElement>(`#${kind}-name-ar`)!.value).toBe('بلاط');
    expect(host.querySelector<HTMLInputElement>(`#${kind}-name-fr`)!.value).toBe('Carrelage');
  } finally { await act(async () => root.unmount()); host.remove(); spy.mockRestore(); }
});

it('retains completed translations on quota failure and retries only the missing language', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const spy = vi.spyOn(api, 'translateCatalogNames')
    .mockResolvedValueOnce({ data: { target: 'en', name: 'Tile' } } as any)
    .mockRejectedValueOnce(Object.assign(new Error('quota'), { code: 'TRANSLATION_QUOTA' }))
    .mockResolvedValueOnce({ data: { target: 'ar', name: 'بلاط' } } as any);
  function Harness() {
    const [names, setNames] = useState<CatalogNamesValue>({ fr: 'Carrelage', en: '', ar: '' });
    return createElement(CatalogNames, { kind: 'category', value: names, onChange: setNames, disabled: false });
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Limite');
    expect(host.querySelector<HTMLInputElement>('#category-name-en')!.value).toBe('Tile');
    expect(host.querySelector<HTMLInputElement>('#category-name-ar')!.disabled).toBe(false);
    await act(async () => host.querySelector('button')!.click());
    expect(spy).toHaveBeenCalledTimes(3);
    expect(spy).toHaveBeenLastCalledWith({ language: 'fr', target: 'ar', name: 'Carrelage' });
    expect(host.querySelector<HTMLInputElement>('#category-name-ar')!.value).toBe('بلاط');
  } finally { await act(async () => root.unmount()); host.remove(); spy.mockRestore(); }
});

it('leaves both prefilled names untouched and only requests the missing language', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const spy = vi.spyOn(api, 'translateCatalogNames').mockResolvedValue({ data: { target: 'fr', name: 'Art' } } as any);
  function Harness() {
    const [names, setNames] = useState<CatalogNamesValue>({ fr: '', en: 'Existing', ar: 'فن' });
    return createElement(CatalogNames, { kind: 'unit', value: names, onChange: setNames, disabled: false });
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => host.querySelector('button')!.click());
    expect(spy).toHaveBeenCalledWith({ language: 'en', target: 'fr', name: 'Existing' });
    expect(host.querySelector<HTMLInputElement>('#unit-name-en')!.value).toBe('Existing');
  } finally { await act(async () => root.unmount()); host.remove(); spy.mockRestore(); }
});


it('keeps Settings usable without reporting a crash when an older Worker returns TRANSLATION_UNAVAILABLE', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const report = vi.spyOn(crashReporter, 'reportCrash').mockImplementation(() => {});
  const spy = vi.spyOn(api, 'translateCatalogNames').mockRejectedValue(Object.assign(new Error('sensitive-provider-body'), { code: 'TRANSLATION_UNAVAILABLE' }));
  function Harness() {
    const [names, setNames] = useState<CatalogNamesValue>({ fr: 'private-name', en: '', ar: '' });
    return createElement(CatalogNames, { kind: 'category', value: names, onChange: setNames, disabled: false });
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('indisponible');
    expect(report).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLInputElement>('#category-name-fr')!.value).toBe('private-name');
    expect(host.querySelector<HTMLInputElement>('#category-name-en')!.value).toBe('');
    expect(host.querySelector<HTMLButtonElement>('button')!.disabled).toBe(false);
    expect(host.textContent).not.toContain('sensitive-provider-body');
    spy.mockRejectedValue(Object.assign(new Error('quota'), { code: 'TRANSLATION_QUOTA' }));
    await act(async () => host.querySelector('button')!.click());
    expect(report).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); spy.mockRestore(); report.mockRestore(); }
});

it('shows a calm Settings notice when the Worker keeps source text as a translation fallback', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const spy = vi.spyOn(api, 'translateCatalogNames').mockResolvedValue({ data: { target: 'en', name: 'Carrelage', provider: 'source', fallback: true } } as any);
  function Harness() {
    const [names, setNames] = useState<CatalogNamesValue>({ fr: 'Carrelage', en: '', ar: 'بلاط' });
    return createElement(CatalogNames, { kind: 'category', value: names, onChange: setNames, disabled: false });
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector<HTMLInputElement>('#category-name-en')!.value).toBe('Carrelage');
    expect(host.querySelector('[role="status"]')?.textContent).toContain('le nom source a été conservé');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); spy.mockRestore(); }
});

it('keeps source-fallback provenance across a partial failure and retry until that field changes', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const spy = vi.spyOn(api, 'translateCatalogNames')
    .mockResolvedValueOnce({ data: { target: 'en', name: 'Carrelage', provider: 'source', fallback: true } } as any)
    .mockRejectedValueOnce(Object.assign(new Error('temporary outage'), { code: 'TRANSLATION_UNAVAILABLE' }))
    .mockResolvedValueOnce({ data: { target: 'ar', name: 'بلاط', provider: 'mymemory' } } as any);
  function Harness() {
    const [names, setNames] = useState<CatalogNamesValue>({ fr: 'Carrelage', en: '', ar: '' });
    return createElement(CatalogNames, { kind: 'category', value: names, onChange: setNames, disabled: false });
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector<HTMLInputElement>('#category-name-en')!.value).toBe('Carrelage');
    expect(host.querySelector('[role="status"]')?.textContent).toContain('le nom source a été conservé');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('indisponible');

    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector<HTMLInputElement>('#category-name-ar')!.value).toBe('بلاط');
    expect(host.querySelector('[role="status"]')?.textContent).toContain('le nom source a été conservé');

    await act(async () => {
      const input = host.querySelector<HTMLInputElement>('#category-name-en')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Tiles');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect([...host.querySelectorAll('[role="status"]')].map(node => node.textContent).join(' ')).not.toContain('le nom source a été conservé');
  } finally { await act(async () => root.unmount()); host.remove(); spy.mockRestore(); }
});

it('provides English and Arabic catalog recovery and provider disclosures', async () => {
  const { MESSAGES } = await import('../i18n/messages');
  for (const key of [
    'Limite de traduction atteinte. Réessayez plus tard ou saisissez les noms manuellement.',
    'Service de traduction indisponible. Réessayez plus tard ou saisissez les noms manuellement.',
    'Traduction indisponible : le nom source a été conservé. Vérifiez les champs avant d’enregistrer.',
    'Le nom saisi est envoyé à MyMemory. Si le service est indisponible, le nom source est conservé; aucune traduction payante n’est appelée. Vérifiez les propositions avant d’enregistrer. Les champs déjà remplis ne sont pas remplacés.',
  ]) {
    const row = MESSAGES.find(([source]) => source === key);
    expect(row?.[1]).toBeTruthy(); expect(row?.[2]).toBeTruthy();
    expect(row?.[1]).not.toBe(key); expect(row?.[2]).not.toBe(key);
  }
});
