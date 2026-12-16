// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import ProviderHealthPanel from '../components/settings/ProviderHealthPanel';

const mocks = vi.hoisted(() => ({ health: vi.fn(), load: vi.fn(), run: vi.fn() }));
vi.mock('../api', () => ({ api: { getProviderHealth: mocks.health } }));
vi.mock('../lib/financeSpeedTest', () => ({ loadFinanceBenchmarkWasm: mocks.load, runFinanceSpeedTest: mocks.run }));

it('runs only on demand in provider health and displays metrics and an unavailable candidate', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.health.mockRejectedValue(new Error('offline'));
  mocks.load.mockResolvedValue(null);
  mocks.run.mockReturnValue({ iterations: 1000, typescript: { totalMs: 4, averageMs: 0.004, operationsPerSecond: 250000 }, wasm: null, parity: null, faster: null, speedup: null });
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ProviderHealthPanel)));
    expect(mocks.load).not.toHaveBeenCalled();
    const button = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Lancer le Speed Test'))!;
    expect(button).toBeTruthy();
    await act(async () => button.click());
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('4.000 ms');
    expect(host.textContent).toContain('0.004000 ms');
    expect(host.textContent).toContain('Opérations / sec');
    expect(host.textContent).toContain('Indisponible dans ce navigateur');
    expect(host.textContent).toContain('Parité : indisponible');
    mocks.run.mockReturnValue({ iterations: 1000, typescript: { totalMs: 4, averageMs: 0.004, operationsPerSecond: 250000 }, wasm: { totalMs: 2, averageMs: 0.002, operationsPerSecond: 500000 }, parity: true, faster: 'Rust/WASM', speedup: 2 });
    await act(async () => button.click());
    expect(host.textContent).toContain('Parité : true');
    expect(host.textContent).toContain('Rust/WASM · 2.00× plus rapide');
    expect(host.textContent).toContain(Math.round(500000).toLocaleString('fr-FR'));
    mocks.run.mockReturnValue({ iterations: 50000, typescript: { totalMs: 0.2, averageMs: 0.000004, operationsPerSecond: null }, wasm: { totalMs: 0.2, averageMs: 0.000004, operationsPerSecond: null }, parity: true, faster: null, speedup: null });
    await act(async () => button.click());
    expect(host.textContent).toContain('Résolution insuffisante');
    expect(host.textContent).toContain('mesure trop courte');
    expect(host.textContent).toContain('Plus rapide : indéterminé');
    expect(host.textContent).not.toContain('1,00×');
    expect(host.textContent).not.toContain('5000000');
    mocks.run.mockReturnValue({ iterations: 50000, typescript: { totalMs: 20, averageMs: 0.0004, operationsPerSecond: 2500000 }, wasm: { totalMs: 15, averageMs: 0.0003, operationsPerSecond: 3333333 }, parity: false, faster: null, speedup: null });
    await act(async () => button.click());
    expect(host.textContent).toContain('Parité : false');
    expect(host.textContent).toContain('comparaison non valide');
    expect(mocks.health).toHaveBeenCalledTimes(1);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
