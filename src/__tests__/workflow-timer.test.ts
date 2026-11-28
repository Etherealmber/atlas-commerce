// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import WorkflowTimer, { type WorkflowBenchmark } from '../components/WorkflowTimer';

it('shows a truthful automatic benchmark state, and renders verified supplied results without controls', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const fixture: WorkflowBenchmark = { task: 'Facture test', dataset: '10 lignes', environment: 'Environnement de test', date: '2026-10-20', repetitions: 5, atlasSeconds: 8.4, spreadsheetSeconds: 9.8, methodologyUrl: 'https://example.com/methodology' };
  try {
    await act(async () => root.render(createElement(WorkflowTimer)));
    expect(host.textContent).toContain('Aucun benchmark comparatif vérifié');
    expect(host.querySelectorAll('button')).toHaveLength(0);
    expect(host.querySelectorAll('output')[0].textContent).toBe('—');
    await act(async () => root.render(createElement(WorkflowTimer, { benchmark: fixture })));
    expect(host.querySelectorAll('output')[0].textContent).toBe('8.4 s');
    expect(host.querySelectorAll('output')[1].textContent).toBe('9.8 s');
    expect(host.textContent).toContain('1.4 s'); expect(host.textContent).toContain('faveur de Atlas Bureau');
    expect(host.textContent).toContain('5 mesures'); expect(host.textContent).toContain('Environnement de test');
    expect(host.querySelector('a')?.href).toBe(fixture.methodologyUrl);
    await act(async () => root.render(createElement(WorkflowTimer, { benchmark: { ...fixture, methodologyUrl: 'javascript:alert(1)' } })));
    expect(host.textContent).toContain('Aucun benchmark comparatif vérifié'); expect(host.querySelector('a')).toBeNull();
    await act(async () => root.render(createElement(WorkflowTimer, { benchmark: { ...fixture, atlasSeconds: NaN } })));
    expect(host.querySelectorAll('output')[0].textContent).toBe('—');
  } finally { await act(async () => root.unmount()); host.remove(); }
});
