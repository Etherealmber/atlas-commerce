// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import PromptBar from '../components/ui/PromptBar';

it('opens the plus menu for uploads and options while keeping effort separate', async () => {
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
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Choisir l\'effort"]')!.click());
    expect(host.querySelector('[role="slider"]')).not.toBeNull();
    expect(host.textContent).not.toContain('Mémoire');
  } finally { await act(async () => root.unmount()); host.remove(); }
});
