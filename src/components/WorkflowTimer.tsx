import { useState } from 'react';
import './workflow-timer.css';

const scenarios = [
  { id: 'invoice', label: 'Créer une facture', atlas: '≈ 20 s', excel: '≈ 5 min', atlasDetail: 'Facture créée dans le parcours Atlas', excelDetail: 'Saisie et mise en forme dans Office', summary: 'Une facture en quelques étapes', description: 'Les temps indiqués sont des estimations fournies pour un usage courant, pas des mesures chronométrées.' },
  { id: 'reports', label: 'Créer un rapport', atlas: 'Moins de 10 s', excel: '≈ 20 min', atlasDetail: 'Rapports disponibles dans Atlas', excelDetail: 'Calculs dans Excel, puis création du rapport dans Office', summary: 'Des rapports prêts à consulter', description: 'Le temps dépend des données, des formules et des modèles utilisés.' },
  { id: 'products', label: 'Ajouter des produits', atlas: '≈ 10 s', excel: '≈ 20–30 s', atlasDetail: 'Saisie des produits dans Atlas', excelDetail: 'Saisie et calculs à préparer dans Excel', summary: 'Une saisie simplifiée', description: 'Le temps dépend du nombre de produits, des données et de la configuration.' },
] as const;

function SpreadsheetIcon() {
  return <svg className="workflow-excel-icon" width="34" height="38" viewBox="0 0 34 38" aria-hidden="true"><path d="M5 1h16l8 8v28H5z" fill="#177348"/><path d="M21 1v8h8" fill="#8ed6ac"/><path d="M8 14h18M8 20h18M8 26h18M8 32h18M14 14v18M20 14v18" stroke="#b5e7c9" strokeWidth="1"/><rect x="1" y="13" width="15" height="17" rx="2" fill="#0b5c37"/><path d="m5 17 7 9m0-9-7 9" stroke="white" strokeWidth="2"/></svg>;
}

export default function WorkflowTimer() {
  const [selected, setSelected] = useState<string>('invoice');
  const scenario = scenarios.find(item => item.id === selected) ?? scenarios[0];
  return <section className="workflow-comparison" aria-labelledby="workflow-timer-title">
    <p className="workflow-kicker">COMPARAISON · USAGES</p>
    <h2 id="workflow-timer-title">Moins de temps à préparer. Plus de temps pour avancer.</h2>
    <p>Découvrez trois exemples de tâches courantes avec Atlas Bureau et un tableur.</p>
    <div className="workflow-card">
      <div className="workflow-options" role="group" aria-label="Choisir une tâche">{scenarios.map(item => <button type="button" key={item.id} aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}><span className="workflow-selected-mark" aria-hidden="true">✓</span>{item.label}</button>)}</div>
      <div className="workflow-results" aria-live="polite">
        <div className="workflow-row"><div className="workflow-product"><img src="/atlas-icon-dark.png" alt="" width="38" height="38" /><strong>Atlas Bureau</strong></div><div className="workflow-time"><strong>{scenario.atlas}</strong><span>{scenario.atlasDetail}</span></div></div>
        <div className="workflow-bar" aria-hidden="true"><span className="workflow-bar-atlas" /></div>
        <div className="workflow-row"><div className="workflow-product"><SpreadsheetIcon /><strong>Excel / Office</strong></div><div className="workflow-time"><strong>{scenario.excel}</strong><span>{scenario.excelDetail}</span></div></div>
        <div className="workflow-bar" aria-hidden="true"><span className="workflow-bar-excel" /></div>
        <div className="workflow-result"><strong>{scenario.summary}</strong><span>{scenario.description}</span></div>
      </div>
      <p className="workflow-disclaimer">Estimations indicatives communiquées par le projet selon l’usage ; elles ne proviennent pas d’un benchmark comparatif vérifié. Les barres sont décoratives ; les résultats réels varient selon la tâche, les données et l’utilisateur.</p>
    </div>
  </section>;
}
