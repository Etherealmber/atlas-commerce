// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import AgentStorageProbe from '../components/settings/AgentStorageProbe';
import { api } from '../api';

it('only checks storage when requested and does not claim a full cutover', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const probe = vi.spyOn(api, 'probeAgentStorage').mockResolvedValue({ data: { key_self_test: 'pass', read_rpc: 'pass', storage_mode_changed: false, write_test_performed: false } });
  try {
    await act(async () => root.render(createElement(AgentStorageProbe)));
    expect(probe).not.toHaveBeenCalled();
    await act(async () => host.querySelector('button')!.click());
    expect(probe).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('Lecture RPC : réussie');
    expect(host.textContent).toContain('ne vérifie pas les écritures');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it.each([undefined, {}, { key_self_test: 'unknown', read_rpc: 'fail' }])('does not claim key success without an explicit pass: %#', async data => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  vi.spyOn(api, 'probeAgentStorage').mockResolvedValue({ data } as any);
  try {
    await act(async () => root.render(createElement(AgentStorageProbe)));
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toContain('Diagnostic indisponible');
    expect(host.textContent).not.toContain('autotest réussi');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});


it('explains an access failure without suggesting the key or write test succeeded', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  vi.spyOn(api, 'probeAgentStorage').mockResolvedValue({ data: { key_self_test: 'pass', read_rpc: 'fail', read_error: 'access_denied', storage_mode_changed: false, write_test_performed: false } });
  try {
    await act(async () => root.render(createElement(AgentStorageProbe)));
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toContain('Accès Supabase refusé');
    expect(host.textContent).not.toContain('Lecture RPC : réussie');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('distinguishes a failed list RPC from a successful complete read diagnostic', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const probe = vi.spyOn(api, 'probeAgentStorage').mockResolvedValue({ data: { key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'fail', list_error: 'access_denied', storage_mode_changed: false, write_test_performed: false } });
  try {
    await act(async () => root.render(createElement(AgentStorageProbe)));
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toContain('Liste RPC indisponible'); expect(host.textContent).toContain('Aucune écriture');
    probe.mockResolvedValue({ data: { key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'pass', storage_mode_changed: false, write_test_performed: false } });
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toContain('Lecture et liste RPC : réussies'); expect(host.textContent).toContain('ne vérifie pas les écritures');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('shows the selected storage and missing contract attestation without claiming activation', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  vi.spyOn(api, 'probeAgentStorage').mockResolvedValue({ data: { key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'pass', selected_storage: 'supabase', contract_verified: false, supabase_advertised: false, storage_mode_changed: false, write_test_performed: false } });
  try {
    await act(async () => root.render(createElement(AgentStorageProbe)));
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toContain('Stockage Agent sélectionné : Supabase');
    expect(host.textContent).toContain('Capacité non annoncée');
    expect(host.textContent).toContain('ne vérifie pas les écritures');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it.each([
  ['verified', 'Une conversation active de votre compte a pu être déchiffrée'],
  ['no_sample', 'Aucune conversation active disponible'],
  ['inconclusive', 'Vérification non concluante'],
] as const)('reports existing-key result without claiming full verification: %s', async (result, message) => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const probe = vi.spyOn(api, 'probeExistingAgentKey').mockResolvedValue({ data: { result, write_test_performed: false } });
  try {
    await act(async () => root.render(createElement(AgentStorageProbe)));
    expect(probe).not.toHaveBeenCalled();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Vérifier une conversation existante')!.click());
    expect(probe).toHaveBeenCalledOnce(); expect(host.textContent).toContain(message);
    expect(host.textContent).not.toContain('toutes les conversations sont vérifiées');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('reports only a fixed failure category, without secret or response data', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const reporter = await import('../lib/crashReporter');
  const report = vi.spyOn(reporter, 'reportCrash').mockImplementation(() => {});
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  vi.spyOn(api, 'probeAgentStorage').mockResolvedValue({ data: { key_self_test: 'fail', key_error: 'missing', read_rpc: 'not_checked', storage_mode_changed: false, write_test_performed: false } });
  try {
    await act(async () => root.render(createElement(AgentStorageProbe)));
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toContain('AGENT_HISTORY_ENCRYPTION_KEY est absente');
    expect(host.textContent).toContain('lectures Supabase n’ont pas été testées');
    expect(report).toHaveBeenCalledOnce();
    expect((report.mock.calls[0][0] as Error).message).toBe('Agent storage diagnostic: missing');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('provides the list RPC category and a privacy-safe actionable issue report', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const reporter = await import('../lib/crashReporter');
  const report = vi.spyOn(reporter, 'reportCrash').mockImplementation(() => {});
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  vi.spyOn(api, 'probeAgentStorage').mockResolvedValue({ data: { key_self_test: 'pass', read_rpc: 'pass', list_rpc: 'fail', list_error: 'endpoint_unavailable', storage_mode_changed: false, write_test_performed: false } });
  try {
    await act(async () => root.render(createElement(AgentStorageProbe)));
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toContain('Fonction RPC introuvable');
    expect(host.textContent).toContain('tentative de signalement automatique');
    const [error, context] = report.mock.calls[0];
    expect((error as Error).message).toBe('Agent storage diagnostic: endpoint_unavailable');
    expect((error as Error).stack).toBe('');
    expect(context?.componentStack).toContain('Étape : liste RPC');
    expect(context?.componentStack).toContain('Aucun test d’écriture');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});
