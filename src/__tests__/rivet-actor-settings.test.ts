// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RivetActorTestPanel from '../components/settings/RivetActorTestPanel';

const { apiMock } = vi.hoisted(() => ({ apiMock: { getRivetDemoCounter: vi.fn(), probeRivetJournalBuffer: vi.fn() } }));
vi.mock('../api', () => ({ api: apiMock }));

async function mountPanel() {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root: Root = createRoot(host);
  await act(async () => root.render(createElement(RivetActorTestPanel)));
  return { host, root };
}

async function clickProbe(host: HTMLElement, buttonIndex = 0) {
  await act(async () => {
    host.querySelectorAll('button')[buttonIndex]!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('owner-only Rivet Settings probes', () => {
  beforeEach(() => {
    apiMock.getRivetDemoCounter.mockReset();
    apiMock.probeRivetJournalBuffer.mockReset();
  });

  it('explains prerequisites and reports a successful actor wake-up without incrementing it', async () => {
    apiMock.getRivetDemoCounter.mockResolvedValue({ success: true, data: { key: 'atlas-demo', count: 4 } });
    const { host, root } = await mountPanel();
    try {
      expect(host.textContent).toContain('tests réservés au propriétaire');
      expect(host.textContent).toContain('RIVET_TOKEN');
      expect(host.textContent).toContain('sans l’incrémenter');
      expect(host.textContent).toContain('JOURNAL_BUFFER');
      await clickProbe(host);
      expect(apiMock.getRivetDemoCounter).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[role="status"]')?.textContent).toContain('Compteur actuel : 4');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('reports an isolated JournalBuffer enqueue, read, and acknowledgement round trip', async () => {
    apiMock.probeRivetJournalBuffer.mockResolvedValue({
      success: true,
      data: { key: 'settings-probe', enqueued: 1, read: 1, acknowledged: 1, pending_count: 0, sink_delivery_tested: false },
    });
    const { host, root } = await mountPanel();
    try {
      await clickProbe(host, 1);
      expect(apiMock.probeRivetJournalBuffer).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[role="status"]')?.textContent).toContain('0 en attente');
      expect(host.querySelector('[role="status"]')?.textContent).toContain('n’est pas testée');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('renders the probe with database diagnostics and keeps it out of API integrations', () => {
    const settingsSource = readFileSync(resolvePath(process.cwd(), 'src/pages/Settings.tsx'), 'utf8');
    const databaseStart = settingsSource.indexOf("{activeTab === 'database' && adminSettings");
    const integrationsStart = settingsSource.indexOf("{activeTab === 'integrations' &&");
    const adminStart = settingsSource.indexOf("{activeTab === 'admin' &&");
    const databaseSection = settingsSource.slice(databaseStart, integrationsStart);
    const integrationsSection = settingsSource.slice(integrationsStart, adminStart);

    expect(databaseStart).toBeGreaterThan(-1);
    expect(databaseSection).toContain("getRole() === 'owner' && <RivetActorTestPanel />");
    expect(integrationsSection).not.toContain('RivetActorTestPanel');
  });
});
