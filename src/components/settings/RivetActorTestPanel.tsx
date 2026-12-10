import { useState } from 'react';
import { Activity, ScrollText } from 'lucide-react';
import { api } from '../../api';

type RivetCounterProbeResult = {
  success: true;
  data: { key: string; count: number };
};

type RivetJournalProbeResult = {
  success: true;
  data: {
    key: string;
    enqueued: number;
    read: number;
    acknowledged: number;
    pending_count: number;
    sink_delivery_tested: false;
  };
};

type ProbeFailure = { code?: string; message?: string };

export default function RivetActorTestPanel() {
  const [busy, setBusy] = useState<'counter' | 'journal' | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const stimulateCounter = async () => {
    if (busy) return;
    setBusy('counter');
    setFeedback(null);
    try {
      const response = await api.getRivetDemoCounter() as RivetCounterProbeResult;
      if (!response?.success || !response.data || !Number.isSafeInteger(response.data.count)) {
        throw new Error('Réponse Rivet invalide.');
      }
      setFeedback({
        ok: true,
        text: `L’Actor « ${response.data.key} » répond. Compteur actuel : ${response.data.count}. Lecture seule, sans incrément.`,
      });
    } catch (error) {
      const failure = error as ProbeFailure;
      const text = failure?.code === 'RIVET_NOT_CONFIGURED'
        ? 'Le secret RIVET_TOKEN manque dans les paramètres Cloudflare Worker.'
        : failure?.code === 'RIVET_ACTOR_UNAVAILABLE'
          ? 'Rivet ne répond pas. Vérifiez que le build de services/rivet-actors est déployé et que RIVET_TOKEN est configuré.'
          : failure?.message || 'Impossible de joindre l’Actor Rivet. Vérifiez le déploiement du build et réessayez.';
      setFeedback({ ok: false, text });
    } finally {
      setBusy(null);
    }
  };

  const stimulateJournalBuffer = async () => {
    if (busy) return;
    setBusy('journal');
    setFeedback(null);
    try {
      const response = await api.probeRivetJournalBuffer() as RivetJournalProbeResult;
      const result = response?.data;
      if (
        !response?.success ||
        result?.key !== 'settings-probe' ||
        result.enqueued !== 1 ||
        result.read !== 1 ||
        result.acknowledged !== 1 ||
        result.pending_count !== 0 ||
        result.sink_delivery_tested !== false
      ) {
        throw new Error('Résultat du test JournalBuffer incomplet.');
      }
      setFeedback({
        ok: true,
        text: 'JournalBuffer vérifié : 1 enveloppe synthétique chiffrée écrite, relue puis acquittée ; 0 en attente. La livraison vers R2/Supabase n’est pas testée.',
      });
    } catch (error) {
      const failure = error as ProbeFailure;
      const text = failure?.code === 'RIVET_NOT_CONFIGURED'
        ? 'Le secret RIVET_TOKEN manque dans les paramètres Cloudflare Worker.'
        : failure?.code === 'RIVET_JOURNAL_BUFFER_UNAVAILABLE'
          ? 'Le build Rivet configuré ne publie pas encore le JournalBuffer de test.'
          : failure?.code === 'RIVET_JOURNAL_PROBE_NOT_EMPTY'
            ? 'La file isolée du test n’est pas vide. Rien n’a été modifié ; vérifiez son état avant de réessayer.'
            : failure?.code === 'RIVET_JOURNAL_PROBE_CLEANUP_FAILED'
              ? 'Échec du test et du nettoyage. Un élément synthétique peut rester dans l’Actor isolé ; vérifiez-le avant un nouvel essai.'
              : failure?.code === 'RIVET_JOURNAL_PROBE_FAILED'
                ? 'Le test JournalBuffer a échoué ; le nettoyage a été tenté. Vérifiez le service Rivet avant de réessayer.'
                : failure?.message || 'Impossible de terminer le test JournalBuffer.';
      setFeedback({ ok: false, text });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="ac-panel" aria-labelledby="rivet-actor-test-title" data-temporary-settings-panel="rivet-actor-test" data-settings-anchor="rivet-actors">
      <div className="ac-settings-panel-head">
        <div>
          <h2 id="rivet-actor-test-title">Rivet Actors &amp; JournalBuffer — tests réservés au propriétaire</h2>
          <span className="ac-settings-panel-sub">
            Sondes isolées, séparées du flux de production.
          </span>
        </div>
        <Activity size={20} aria-hidden="true" />
      </div>
      <p style={{ fontSize: 13, lineHeight: 1.6, margin: '0 0 10px' }}>
        La première sonde réveille et lit <code>counter / atlas-demo</code> sans l’incrémenter. La seconde écrit une seule enveloppe chiffrée synthétique dans <code>journalBuffer / settings-probe</code>, la relit puis l’acquitte.
      </p>
      <p style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--muted)', margin: '0 0 12px' }}>
        <strong>Important :</strong> ces sondes ciblent le cluster Rivet configuré. Le test JournalBuffer n’envoie rien vers R2/Supabase, ne touche pas à la file Cloudflare <code>JOURNAL_BUFFER</code> ni aux données métier. La production reste sur Cloudflare jusqu’à validation séparée de la migration, de la livraison et du retour arrière.
      </p>
      <p style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--muted)', margin: '0 0 12px' }}>
        <strong>Prérequis :</strong> un build de <code>services/rivet-actors</code> avec les Actors requis dans le cluster et le secret <code>RIVET_TOKEN</code> côté Worker. Le token reste côté serveur. Le test local complet est documenté dans <code>services/rivet-actors/README.md</code>.
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button type="button" className="secondary" disabled={busy !== null} onClick={() => void stimulateCounter()}>
          <Activity size={16} aria-hidden="true" /> {busy === 'counter' ? 'Activation en cours…' : 'Stimuler l’Actor compteur'}
        </button>
        <button type="button" className="secondary" disabled={busy !== null} onClick={() => void stimulateJournalBuffer()}>
          <ScrollText size={16} aria-hidden="true" /> {busy === 'journal' ? 'Test JournalBuffer en cours…' : 'Tester JournalBuffer'}
        </button>
      </div>
      {feedback && (
        <p role={feedback.ok ? 'status' : 'alert'} style={{ fontSize: 13, lineHeight: 1.5, margin: '10px 0 0', color: feedback.ok ? 'var(--ok, #15803d)' : 'var(--bad, #b91c1c)' }}>
          {feedback.text}
        </p>
      )}
    </section>
  );
}
