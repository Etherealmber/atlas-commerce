import { useState } from 'react';
import { Activity } from 'lucide-react';
import { api } from '../../api';

type RivetProbeResult = {
  success: true;
  data: { key: string; count: number };
};

export default function RivetActorTestPanel() {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const stimulate = async () => {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const response = await api.getRivetDemoCounter() as RivetProbeResult;
      if (!response?.success || !response.data || !Number.isSafeInteger(response.data.count)) {
        throw new Error('Réponse Rivet invalide.');
      }
      setFeedback({
        ok: true,
        text: `L’Actor « ${response.data.key} » répond. Compteur actuel : ${response.data.count}. Actualisez ensuite Production → Runners dans Rivet.`,
      });
    } catch (error) {
      const failure = error as { code?: string; message?: string };
      const text = failure?.code === 'RIVET_NOT_CONFIGURED'
        ? 'Le secret RIVET_TOKEN manque dans les paramètres Cloudflare Worker.'
        : failure?.code === 'RIVET_ACTOR_UNAVAILABLE'
          ? 'Rivet ne répond pas. Vérifiez que le build de services/rivet-actors a été déployé et que RIVET_TOKEN est configuré.'
          : failure?.message || 'Impossible de joindre l’Actor Rivet. Vérifiez le déploiement du build et réessayez.';
      setFeedback({ ok: false, text });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="ac-panel" aria-labelledby="rivet-actor-test-title" data-temporary-settings-panel="rivet-actor-test">
      <div className="ac-settings-panel-head">
        <div>
          <h2 id="rivet-actor-test-title">Rivet Actors — test temporaire</h2>
          <span className="ac-settings-panel-sub">
            Déclenche l’Actor démo pour vérifier que Rivet démarre un runner.
          </span>
        </div>
        <Activity size={20} aria-hidden="true" />
      </div>
      <p style={{ fontSize: 13, lineHeight: 1.6, margin: '0 0 10px' }}>
        Ce bouton crée ou réveille l’Actor isolé <code>counter / atlas-demo</code> et lit sa valeur, sans l’incrémenter. Il ne migre aucune donnée des Durable Objects et ne touche pas aux données métier.
      </p>
      <p style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--muted)', margin: '0 0 12px' }}>
        <strong>Prérequis :</strong> déployer un build de <code>services/rivet-actors</code> dans le cluster (pour faire apparaître l’endpoint du serveur applicatif), puis configurer <code>RIVET_TOKEN</code> comme secret Cloudflare Worker. Le token reste côté serveur.
      </p>
      <button type="button" className="secondary" disabled={busy} onClick={() => void stimulate()}>
        {busy ? 'Activation en cours…' : 'Stimuler l’Actor de test'}
      </button>
      {feedback && (
        <p role={feedback.ok ? 'status' : 'alert'} style={{ fontSize: 13, lineHeight: 1.5, margin: '10px 0 0', color: feedback.ok ? 'var(--ok, #15803d)' : 'var(--bad, #b91c1c)' }}>
          {feedback.text}
        </p>
      )}
    </section>
  );
}
