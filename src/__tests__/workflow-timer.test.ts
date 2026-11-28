// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import WorkflowTimer from '../components/WorkflowTimer';

it('shows usage estimates automatically and changes scenarios without claiming measured benchmarks', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(WorkflowTimer)));
    expect(host.textContent).toContain('≈ 20 s'); expect(host.textContent).toContain('≈ 5 min');
    expect(host.textContent).toContain('ne proviennent pas d’un benchmark comparatif vérifié');
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/atlas-icon-dark.png');
    expect(host.querySelector('svg')).not.toBeNull();
    const buttons = host.querySelectorAll('button');
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
    await act(async () => buttons[1].click());
    expect(host.textContent).toContain('Moins de 10 s'); expect(host.textContent).toContain('≈ 20 min'); expect(host.textContent).toContain('Calculs dans Excel');
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    await act(async () => buttons[2].click());
    expect(host.textContent).toContain('≈ 10 s'); expect(host.textContent).toContain('≈ 20–30 s'); expect(host.textContent).toContain('Saisie et calculs');
  } finally { await act(async () => root.unmount()); host.remove(); }
});
