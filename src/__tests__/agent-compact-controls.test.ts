// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import PromptBar from '../components/ui/PromptBar';

it('opens the plus menu for uploads and options with effort in the options menu', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host); const attach = vi.fn();
  try {
    await act(async () => root.render(createElement(PromptBar, {
      onAttach: attach, efforts: ['Rapide', 'Normal'], defaultEffort: 'Normal',
      plusMenuExtra: createElement('button', { type: 'button' }, 'Mémoire'),
    })));
    const plus = host.querySelector<HTMLButtonElement>('[aria-label="Options et pièces jointes"]')!;
    await act(async () => plus.click());
    expect(plus.getAttribute('aria-expanded')).toBe('true');
    expect(host.textContent).toContain('Photos & fichiers');
    expect(host.textContent).toContain('Mémoire');
    expect(attach).not.toHaveBeenCalled();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Photos & fichiers'))!.click());
    expect(attach).toHaveBeenCalledOnce();
    await act(async () => plus.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Choisir l\'effort"]')!.click());
    const slider = host.querySelector<HTMLElement>('[role="slider"]')!;
    expect(slider).not.toBeNull();
    expect(document.activeElement).toBe(slider);
    await act(async () => slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
    expect(slider.getAttribute('aria-valuetext')).toBe('Rapide');
    await act(async () => slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(host.querySelector('[role="slider"]')).toBeNull();
    expect(host.textContent).not.toContain('Mémoire');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('keeps model choice keyboard accessible from the options menu', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PromptBar, { models: [{ key: 'a', name: 'Modèle A' }, { key: 'b', name: 'Modèle B' }], onDictate: vi.fn() })));
    expect(host.querySelectorAll('.prompt-bar__bar > button')).toHaveLength(3);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Options et pièces jointes"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Choisir le modèle"]')!.click());
    const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(document.activeElement).toBe(input);
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Options et pièces jointes"]')!.click());
    expect(host.querySelector('[aria-label="Choisir le modèle"]')?.textContent).toContain('Modèle B');
  } finally { await act(async () => root.unmount()); host.remove(); }
});
