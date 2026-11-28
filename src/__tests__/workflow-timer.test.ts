// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import WorkflowTimer from '../components/WorkflowTimer';

it('measures user-controlled runs without inventing benchmark numbers and resets', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const clock = vi.spyOn(performance, 'now'); let now = 100; clock.mockImplementation(() => now);
  try {
    await act(async () => root.render(createElement(WorkflowTimer)));
    expect(host.textContent).toContain('ne constitue pas un benchmark publié');
    const buttons = () => [...host.querySelectorAll('button')];
    await act(async () => buttons()[0].click()); now += 2000; await act(async () => buttons()[0].click());
    await act(async () => buttons()[1].click()); now += 5000; await act(async () => buttons()[1].click());
    expect(host.textContent).toContain('3.0 s');
    await act(async () => buttons()[2].click()); expect(host.textContent).toContain('Les résultats apparaîtront');
  } finally { await act(async () => root.unmount()); host.remove(); clock.mockRestore(); }
});
