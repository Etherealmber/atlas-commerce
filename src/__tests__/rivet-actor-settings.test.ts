// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RivetActorTestPanel from '../components/settings/RivetActorTestPanel';

const { apiMock } = vi.hoisted(() => ({ apiMock: { getRivetDemoCounter: vi.fn() } }));
vi.mock('../api', () => ({ api: apiMock }));

async function mountPanel() {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root: Root = createRoot(host);
  await act(async () => root.render(createElement(RivetActorTestPanel)));
  return { host, root };
}

async function clickProbe(host: HTMLElement) {
  await act(async () => {
    host.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('temporary Rivet Actor settings probe', () => {
  beforeEach(() => apiMock.getRivetDemoCounter.mockReset());

  it('explains prerequisites and reports a successful actor wake-up without incrementing it', async () => {
    apiMock.getRivetDemoCounter.mockResolvedValue({ success: true, data: { key: 'atlas-demo', count: 4 } });
    const { host, root } = await mountPanel();
    try {
      expect(host.textContent).toContain('test temporaire');
      expect(host.textContent).toContain('RIVET_TOKEN');
      expect(host.textContent).toContain('sans l’incrémenter');
      await clickProbe(host);
      expect(apiMock.getRivetDemoCounter).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[role="status"]')?.textContent).toContain('Compteur actuel : 4');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

});
