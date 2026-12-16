import { useRef, useState } from 'react';
import { loadFinanceBenchmarkWasm, runFinanceSpeedTest, type SpeedMetrics, type SpeedResult } from '../../lib/financeSpeedTest';

function Metrics({ label, metrics }: { label: string; metrics: SpeedMetrics | null }) {
  return <div className="speed-test__metric"><strong>{label}</strong>{metrics ? <dl>
    <div><dt>Total</dt><dd>{metrics.totalMs.toFixed(3)} ms{metrics.operationsPerSecond === null ? ' (mesure trop courte)' : ''}</dd></div>
    <div><dt>Moyenne / itération</dt><dd>{metrics.operationsPerSecond === null ? '—' : `${metrics.averageMs.toFixed(6)} ms`}</dd></div>
    <div><dt>Opérations / sec</dt><dd>{metrics.operationsPerSecond === null ? 'Résolution insuffisante' : Math.round(metrics.operationsPerSecond).toLocaleString('fr-FR')}</dd></div>
  </dl> : <p>Indisponible dans ce navigateur.</p>}</div>;
}

export default function FinanceSpeedTest() {
  const [result, setResult] = useState<SpeedResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true); setFailed(false); setResult(null);
    try {
      const candidate = await loadFinanceBenchmarkWasm();
      setResult(runFinanceSpeedTest({ candidate }));
    } catch { setFailed(true); }
    finally { running.current = false; setBusy(false); }
  };
  return <section className="speed-test" aria-labelledby="speed-test-title">
    <div className="speed-test__heading"><div><p className="database-health__section-kicker">DIAGNOSTIC LOCAL</p><h3 id="speed-test-title">Speed Test</h3></div>
      <button type="button" className="secondary" onClick={() => void run()} disabled={busy}>{busy ? 'Test en cours…' : 'Lancer le Speed Test'}</button></div>
    <p>Arrondi finance sur données fictives, dans ce navigateur uniquement. Le chargement du module WASM statique peut être nécessaire ; aucune donnée métier n’est utilisée.</p>
    <div aria-live="polite">{failed && <p>Le test n’a pas pu être exécuté.</p>}{result && <>
      <p>{result.iterations} itérations après échauffement · temps de chargement exclu. Les résultats varient selon le navigateur et la résolution du chronomètre. Les débits et comparaisons sont masqués si la mesure est trop courte ou trop proche.</p>
      <div className="speed-test__grid"><Metrics label="TypeScript" metrics={result.typescript} /><Metrics label="Rust/WASM" metrics={result.wasm} /></div>
      <p><strong>Parité :</strong> {result.parity === null ? 'indisponible' : String(result.parity)}</p>
      <p><strong>Plus rapide :</strong> {result.parity === false ? 'comparaison non valide (résultats différents)' : result.faster && result.speedup !== null ? `${result.faster} · ${result.speedup.toFixed(2)}× plus rapide` : 'indéterminé'}</p>
    </>}</div>
  </section>;
}
