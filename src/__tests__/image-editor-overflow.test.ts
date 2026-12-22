// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ImageWorkbench } from '../components/ProductImageEditor';
import ImageAnnotator from '../components/ui/ImageAnnotator';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('keeps photo zoom and original actions functional inside a dialog', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const changed = vi.fn(); const src = 'data:image/png;base64,YQ==';
  try {
    await act(async () => root.render(createElement('div', { role: 'dialog' }, createElement(ImageWorkbench, { src, onChange: changed }))));
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    const click = async (label: string) => act(async () => dialog.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
    expect(dialog.textContent).toContain('100%');
    await click('Zoom avant'); expect(dialog.textContent).toContain('150%');
    await click('Plus d’actions sur la photo');
    expect(dialog.querySelector('[role="menu"]')).not.toBeNull();
    const action = (label: string) => [...dialog.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === label)!;
    await act(async () => action('Taille réelle (1:1)').click()); expect(dialog.textContent).toContain('100%');
    await click('Plus d’actions sur la photo');
    await act(async () => action('Revenir à la photo d’origine').click());
    expect(changed).toHaveBeenCalledWith(src);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('preserves checked annotation options and closes the menu before the dialog on Escape', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const onClose = vi.fn();
  try {
    await act(async () => root.render(createElement(ImageAnnotator, { src: 'data:image/png;base64,YQ==', name: 'photo.png', onSave: vi.fn(), onClose })));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const trigger = dialog.querySelector<HTMLButtonElement>('[aria-label="Plus d’outils d’annotation"]')!;
    await act(async () => trigger.click());
    const option = (label: string) => [...dialog.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')].find(item => item.textContent === label)!;
    expect(option('Couleur #b87333').getAttribute('aria-checked')).toBe('true');
    await act(async () => option('Couleur #dc2626').click());
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => trigger.click());
    expect(option('Couleur #dc2626').getAttribute('aria-checked')).toBe('true');
    await act(async () => option('Trait épais').click());
    await act(async () => trigger.click());
    expect(option('Trait épais').getAttribute('aria-checked')).toBe('true');
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(dialog.querySelector('[role="menu"]')).toBeNull(); expect(onClose).not.toHaveBeenCalled();
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(onClose).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
