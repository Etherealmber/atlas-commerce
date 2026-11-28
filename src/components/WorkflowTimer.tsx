import { useEffect, useState } from 'react';
import './workflow-timer.css';

type Timer = { started: number | null; elapsed: number; finished: boolean };
const initial = (): Timer => ({ started: null, elapsed: 0, finished: false });

/** A manual stopwatch, not a synthetic benchmark or a performance claim. */
export default function WorkflowTimer() {
  const [timers, setTimers] = useState<[Timer, Timer]>([initial(), initial()]);
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!timers.some(t => t.started !== null)) return;
    const id = window.setInterval(() => setNow(performance.now()), 100);
    return () => window.clearInterval(id);
  }, [timers]);
  const toggle = (index: number) => {
    const time = performance.now(); setNow(time);
    setTimers(previous => previous.map((timer, i) => i !== index ? timer : timer.started === null
      ? { started: time, elapsed: 0, finished: false }
      : { started: null, elapsed: time - timer.started, finished: true }) as [Timer, Timer]);
  };
  const duration = (t: Timer) => t.started === null ? t.elapsed : Math.max(0, now - t.started);
  const bothDone = timers.every(t => t.finished && t.elapsed > 0);
  const difference = bothDone ? Math.abs(timers[0].elapsed - timers[1].elapsed) / 1000 : 0;
  return <section className="dl-container workflow-comparison" aria-labelledby="workflow-timer-title">
    <p className="workflow-kicker">COMPARAISON · À VOUS DE MESURER</p>
    <h2 id="workflow-timer-title">Chronométrez votre façon de travailler.</h2>
    <p>Choisissez la même tâche et les mêmes données sur Atlas Bureau et votre tableur, puis mesurez chaque parcours. Ce chronomètre manuel ne lance aucune application et ne constitue pas un benchmark publié.</p>
    <div className="workflow-card">
      {(['Atlas Bureau', 'Tableur (par exemple Excel)'] as const).map((label, index) => <div className="workflow-row" key={label}>
        <div><strong>{label}</strong><span>{timers[index].finished ? 'Mesure terminée' : timers[index].started !== null ? 'Chronomètre en cours' : 'Prêt à mesurer'}</span></div>
        <div className="workflow-controls"><output aria-label={`Temps ${label}`}>{(duration(timers[index]) / 1000).toFixed(1)} s</output><button type="button" onClick={() => toggle(index)}>{timers[index].started !== null ? 'Arrêter' : timers[index].finished ? 'Recommencer' : 'Démarrer'}</button></div>
      </div>)}
      <div className="workflow-result" aria-live="polite">{bothDone ? <><strong>{difference.toFixed(1)} s</strong><span>d’écart pour vos deux mesures. Les résultats dépendent de la tâche et de votre environnement.</span></> : <><strong>À vous</strong><span>Les résultats apparaîtront après les deux mesures.</span></>}<button type="button" onClick={() => setTimers([initial(), initial()])}>Réinitialiser</button></div>
    </div>
  </section>;
}
