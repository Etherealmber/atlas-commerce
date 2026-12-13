// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ProviderHealthPanel from '../components/settings/ProviderHealthPanel';

const { apiMock } = vi.hoisted(() => ({ apiMock: { getProviderHealth: vi.fn() } }));
vi.mock('../api', () => ({ api: apiMock }));

async function mountPanel() {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root: Root = createRoot(host);
  await act(async () => root.render(createElement(ProviderHealthPanel)));
  return { host, root };
}

const connectedHealth = {
  success: true,
  data: {
    checked_at: '2026-12-12T04:02:00.000Z',
    rivet: {
      selected: true,
      configured: true,
      connected: true,
      status: 'connected',
      actors: {
        counter: { status: 'healthy', latency_ms: 22, read_rpc: 'pass' },
        journalBuffer: { status: 'healthy', latency_ms: 35, pending_count: 2, oldest_pending: '2026-12-12T04:00:00.000Z', last_failure: null },
        demoHub: { status: 'healthy', latency_ms: 29, read_rpc: 'pass' },
        restoreCoordinator: { status: 'healthy', latency_ms: 41, read_rpc: 'pass', schema: 1 },
      },
    },
    upstash: { selected: true, configured: true, connected: true, status: 'connected', latency_ms: 18 },
  },
};

describe('read-only provider health in Settings', () => {
  beforeEach(() => {
    apiMock.getProviderHealth.mockReset();
    apiMock.getProviderHealth.mockResolvedValue(connectedHealth);
  });

  it('shows real Rivet Actor status and Upstash PING without a synthetic write probe', async () => {
    const { host, root } = await mountPanel();
    try {
      await act(async () => { await Promise.resolve(); });
      expect(apiMock.getProviderHealth).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain('Rivet & Upstash');
      expect(host.textContent).toContain('Actor counter');
      expect(host.textContent).toContain('Actor journalBuffer');
      expect(host.textContent).toContain('Actor demoHub');
      expect(host.textContent).toContain('Actor restoreCoordinator');
      expect(host.textContent).toContain('schéma 1');
      expect(host.textContent).toContain('2 événement(s) en attente');
      expect(host.textContent).toContain('Upstash Redis');
      expect(host.textContent).toContain('PING 18 ms');
      expect(host.textContent).not.toContain('enveloppe synthétique');
      expect(host.textContent).not.toContain('Tester JournalBuffer');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('renders the real health panel on the database settings page, not in integrations', () => {
    const settingsSource = readFileSync(resolvePath(process.cwd(), 'src/pages/Settings.tsx'), 'utf8');
    const databaseStart = settingsSource.indexOf("{activeTab === 'database' && adminSettings");
    const integrationsStart = settingsSource.indexOf("{activeTab === 'integrations' &&");
    const adminStart = settingsSource.indexOf("{activeTab === 'admin' &&");
    const databaseSection = settingsSource.slice(databaseStart, integrationsStart);
    const integrationsSection = settingsSource.slice(integrationsStart, adminStart);

    expect(databaseStart).toBeGreaterThan(-1);
    expect(databaseSection).toContain("getRole() === 'owner' && <ProviderHealthPanel />");
    expect(databaseSection).not.toContain('RivetActorTestPanel');
    expect(integrationsSection).not.toContain('ProviderHealthPanel');
  });
});
