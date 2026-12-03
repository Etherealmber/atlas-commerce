import { useState } from 'react';
import { ArrowLeft, ArrowRight, BarChart3, Boxes, ScanLine, Smartphone, Wallet } from 'lucide-react';
import { WELCOME_PREVIEWS } from '../lib/welcome';
import './welcome-interactive-preview.css';

const samples = [
  { icon: BarChart3, labels: ['Vue du jour', 'Trésorerie', 'Stock bas'], details: ['Vos indicateurs principaux en un coup d’œil.', 'Consultez les entrées et les sorties de trésorerie.', 'Retrouvez les articles à réapprovisionner.'] },
  { icon: BarChart3, labels: ['Créances', 'Fournisseurs', 'Période'], details: ['Suivez les montants dus par vos clients.', 'Consultez les montants dus aux fournisseurs.', 'Changez la période pour comparer vos indicateurs.'] },
  { icon: Boxes, labels: ['Catalogue', 'Alertes', 'Étiquettes'], details: ['Organisez vos produits et leurs références.', 'Repérez les niveaux de stock faibles.', 'Préparez des étiquettes pour vos produits.'] },
  { icon: Smartphone, labels: ['Accueil', 'Actions', 'Agent'], details: ['Retrouvez les informations essentielles sur téléphone.', 'Consultez les demandes de votre équipe.', 'Demandez de l’aide à Atlas Agent.'] },
  { icon: Boxes, labels: ['Produits', 'Recherche', 'Réapprovisionnement'], details: ['Accédez à votre catalogue mobile.', 'Retrouvez une référence rapidement.', 'Repérez les produits sous leur seuil.'] },
  { icon: Wallet, labels: ['Recettes', 'Dépenses', 'Solde'], details: ['Consultez les encaissements.', 'Suivez vos dépenses enregistrées.', 'Visualisez les mouvements de caisse et de banque.'] },
  { icon: ScanLine, labels: ['Scanner', 'Identifier', 'Proposer'], details: ['Utilisez la caméra pour lire un code-barres.', 'Retrouvez la fiche associée à la référence.', 'Proposez une action à valider depuis le bureau.'] },
] as const;

/** A safe interactive illustration, never connected to a user's data. */
export function WelcomePreview({ index, onPrevious, onNext }: { index: number; onPrevious: () => void; onNext: () => void }) {
  const preview = WELCOME_PREVIEWS[index];
  const sample = samples[index];
  const [selected, setSelected] = useState(0);
  const Icon = sample.icon;
  return <section className="welcome-panel welcome-panel-wide welcome-preview-step" aria-labelledby="welcome-preview-title">
    <p className="welcome-kicker">Découvrez Atlas · Aperçu {index + 1} sur {WELCOME_PREVIEWS.length}</p>
    <h2 id="welcome-preview-title" className="welcome-title" tabIndex={-1}>{preview.title}</h2>
    <p className="welcome-sub">{preview.description}</p>
    <div className="welcome-interactive" aria-label="Aperçu interactif fictif">
      <div className="welcome-interactive__header"><span><Icon size={18} /> Atlas Commerce</span><small>APERÇU FICTIF</small></div>
      <p>Explorez cet aperçu : choisissez une fonction pour en savoir plus.</p>
      <div className="welcome-interactive__options" role="group" aria-label="Fonctions de l’aperçu">{sample.labels.map((label, i) => <button type="button" key={label} aria-pressed={selected === i} onClick={() => setSelected(i)}>{label}<ArrowRight size={15} aria-hidden="true" /></button>)}</div>
      <div className="welcome-interactive__detail" role="status"><strong>{sample.labels[selected]}</strong><p>{sample.details[selected]}</p><small>Aucune donnée réelle n’est modifiée.</small></div>
    </div>
    <div className="welcome-nav"><button type="button" className="welcome-btn-ghost" onClick={onPrevious}><ArrowLeft size={16} aria-hidden="true" /> Précédent</button><button type="button" className="welcome-cta" onClick={onNext}>Suivant <ArrowRight size={16} aria-hidden="true" /></button></div>
  </section>;
}
