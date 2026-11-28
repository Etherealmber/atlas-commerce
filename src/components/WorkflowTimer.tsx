import './workflow-timer.css';

/** A paired, documented benchmark of the same workflow in both applications. */
export type WorkflowBenchmark = {
  task: string;
  dataset: string;
  environment: string;
  date: string;
  repetitions: number;
  atlasSeconds: number;
  spreadsheetSeconds: number;
  methodologyUrl: string;
};

// No comparable Atlas Bureau / Excel measurements have been verified yet.
// Replace only with an independently documented, reproducible paired benchmark.
const PUBLISHED_BENCHMARK: WorkflowBenchmark | null = null;

function isValidBenchmark(value: WorkflowBenchmark | null): value is WorkflowBenchmark {
  if (!value || !value.task.trim() || !value.dataset.trim() || !value.environment.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(value.date) || !Number.isInteger(value.repetitions) || value.repetitions < 1 || !Number.isFinite(value.atlasSeconds) || value.atlasSeconds <= 0 || !Number.isFinite(value.spreadsheetSeconds) || value.spreadsheetSeconds <= 0) return false;
  try { return new URL(value.methodologyUrl).protocol === 'https:'; } catch { return false; }
}

export default function WorkflowTimer({ benchmark = PUBLISHED_BENCHMARK }: { benchmark?: WorkflowBenchmark | null }) {
  const measured = isValidBenchmark(benchmark) ? benchmark : null;
  const difference = measured ? Math.abs(measured.atlasSeconds - measured.spreadsheetSeconds) : null;
  const winner = measured && measured.atlasSeconds !== measured.spreadsheetSeconds ? (measured.atlasSeconds < measured.spreadsheetSeconds ? 'Atlas Bureau' : 'le tableur') : null;
  return <section className="dl-container workflow-comparison" aria-labelledby="workflow-timer-title">
    <p className="workflow-kicker">COMPARAISON · BENCHMARK</p>
    <h2 id="workflow-timer-title">Le temps de travail, comparé.</h2>
    <p>Une comparaison utile mesure la même tâche, avec les mêmes données et dans les mêmes conditions. Les résultats apparaissent automatiquement lorsqu’un benchmark vérifié est disponible.</p>
    <div className="workflow-card">
      <div className="workflow-row"><div><strong>Atlas Bureau</strong><span>{measured ? 'Temps mesuré' : 'Mesure comparable non publiée'}</span></div><output aria-label="Temps Atlas Bureau">{measured ? `${measured.atlasSeconds.toFixed(1)} s` : '—'}</output></div>
      <div className="workflow-row"><div><strong>Tableur (par exemple Excel)</strong><span>{measured ? 'Temps mesuré' : 'Mesure comparable non publiée'}</span></div><output aria-label="Temps tableur">{measured ? `${measured.spreadsheetSeconds.toFixed(1)} s` : '—'}</output></div>
      <div className="workflow-result">
        {measured ? <><strong>{difference!.toFixed(1)} s</strong><span>{winner ? `d’écart en faveur de ${winner}.` : 'd’écart entre les deux mesures.'} {measured.task} · {measured.dataset} · {measured.repetitions} mesure{measured.repetitions > 1 ? 's' : ''} · {measured.environment} · {measured.date}. <a href={measured.methodologyUrl} target="_blank" rel="noopener noreferrer">Méthodologie et résultats</a></span></> : <><strong>À venir</strong><span>Aucun benchmark comparatif vérifié n’est disponible pour le moment. Nous n’affichons pas de temps estimés comme des mesures réelles.</span></>}
      </div>
    </div>
  </section>;
}
