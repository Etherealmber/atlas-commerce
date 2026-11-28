import './excel-comparison.css';

const rows = [
  ['Finalité', 'Gestion commerciale : produits, ventes et factures', 'Tableur généraliste pour organiser et analyser des données'],
  ['Stock et ventes', 'Parcours métier intégrés à votre instance', 'Tableaux à créer ou à adapter à votre activité'],
  ['Factures et documents', 'Devis, factures et reçus dans les parcours Atlas', 'Modèles et mises en page à créer ou à adapter'],
  ['Analyse personnalisée', 'Rapports métier disponibles selon vos accès', 'Formules, tableaux et graphiques personnalisables'],
  ['Code et accès', 'Code ouvert ; instance à déployer et configurer', 'Excel pour le web gratuit ; offres et fonctionnalités varient'],
];

export default function ExcelComparison() {
  return <section className="atlas-compare" aria-labelledby="excel-comparison-title">
    <div className="atlas-compare-intro"><p>COMPARAISON · USAGES</p><h2 id="excel-comparison-title">Atlas Commerce ou Excel&nbsp;?</h2><p>Deux outils aux objectifs différents. Comparez leurs approches pour choisir celle qui convient à votre activité, ou utilisez-les ensemble.</p></div>
    <div className="atlas-compare-card">
      <div className="atlas-compare-head"><strong>Atlas Commerce / Microsoft Excel</strong><span>Fonctionnalités générales · sources ci-dessous</span></div>
      <div className="atlas-compare-scroll" role="region" aria-label="Tableau comparatif, défilement horizontal" tabIndex={0}>
        <table><thead><tr><th scope="col">Critère</th><th scope="col">Atlas Commerce</th><th scope="col">Microsoft Excel</th></tr></thead><tbody>{rows.map(([label, atlas, excel]) => <tr key={label}><th scope="row">{label}</th><td>{atlas}</td><td>{excel}</td></tr>)}</tbody></table>
      </div>
      <p className="atlas-compare-sources">Les fonctions Atlas dépendent de la version, des réglages et des permissions. Excel peut être adapté avec des modèles ou intégrations ; ses offres varient. Aucune mesure de vitesse n’est présentée ici. Sources : <a href="https://github.com/Etherealmber/atlas-commerce" target="_blank" rel="noopener noreferrer">projet Atlas Commerce</a> · <a href="https://support.microsoft.com/en-us/office/create-and-format-tables-e81aa349-b006-4f8a-9806-5af9df0ac664" target="_blank" rel="noopener noreferrer">tableaux Excel</a> · <a href="https://www.microsoft.com/en-us/microsoft-365/excel" target="_blank" rel="noopener noreferrer">offres Excel</a>.</p>
    </div>
  </section>;
}
