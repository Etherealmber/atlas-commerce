import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Database, RefreshCw, ScrollText, Server } from 'lucide-react';
import { api } from '../../api';
import './database-health.css';

type ActorHealth = {
  status: string;
  latency_ms: number | null;
  pending_count?: number;
  oldest_pending?: string | null;
  last_failure?: { reason: string; at: string | null } | null;
  schema?: number | null;
  read_rpc?: string;
};
type Health = {
  checked_at: string;
  rivet: {
    selected: boolean;
    configured: boolean;
    connected: boolean;
    status: string;
    actors: { counter: ActorHealth; journalBuffer: ActorHealth; demoHub: ActorHealth; restoreCoordinator: ActorHealth };
  };
  upstash: {
    selected: boolean;
    configured: boolean;
    connected: boolean;
    status: string;
    failure_category: string | null;
    latency_ms: number | null;
  };
};

function statusLabel(value?: string): string {
  if (value === 'connected' || value === 'healthy') return 'Connecté';
  if (value === 'partial') return 'Partiel';
  if (value === 'unreachable' || value === 'unavailable') return 'Indisponible';
  if (value === 'not_configured') return 'Non configuré';
  return 'Inconnu';
}

const UPSTASH_FAILURE_LABELS: Record<string, string> = {
  auth_rejected: 'Identifiants refusés',
  redirect_rejected: 'Redirection refusée',
  http_error: 'Erreur HTTP Upstash',
  command_error: 'Commande Redis refusée',
  invalid_response: 'Réponse Redis invalide',
  network_error: 'Erreur réseau',
  timeout: 'Délai dépassé',
  response_too_large: 'Réponse trop volumineuse',
  rust_core_unavailable: 'Noyau Rust/WASM indisponible',
  unknown: 'Erreur fournisseur inconnue',
};

function upstashStatusLabel(status?: string, failureCategory?: string | null): string {
  const failure = failureCategory || (status && status !== 'connected' && status !== 'not_configured' ? status : '');
  return failure ? UPSTASH_FAILURE_LABELS[failure] || 'Erreur fournisseur inconnue' : statusLabel(status);
}

function latency(value?: number | null): string {
  return Number.isFinite(value) ? `${Math.max(0, Math.round(Number(value)))} ms` : '—';
}

export default function ProviderHealthPanel() {
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const mounted = useRef(false);
  const running = useRef(false);

  const refresh = useCallback(async (alive: () => boolean = () => true) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const result = await api.getProviderHealth();
      if (!alive()) return;
      setHealth(result.data);
      setError('');
    } catch {
      if (!alive()) return;
      setError('Le statut des fournisseurs est momentanément indisponible.');
    } finally {
      running.current = false;
      if (alive()) setBusy(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh(() => mounted.current);
    return () => { mounted.current = false; };
  }, [refresh]);

  useEffect(() => {
    if (!autoRefresh) return;
    const poll = () => {
      if (document.visibilityState === 'visible') void refresh(() => mounted.current);
    };
    const timer = window.setInterval(poll, 60_000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [autoRefresh, refresh]);

  const rivet = health?.rivet;
  const counter = rivet?.actors.counter;
  const journal = rivet?.actors.journalBuffer;
  const demoHub = rivet?.actors.demoHub;
  const restoreCoordinator = rivet?.actors.restoreCoordinator;
  const upstash = health?.upstash;
  const journalDetail = !journal
    ? 'Vérification de l’Actor de journal…'
    : `${journal.pending_count ?? 0} événement(s) en attente${journal.oldest_pending ? ` · le plus ancien ${new Date(journal.oldest_pending).toLocaleString('fr-FR')}` : ''}${journal.last_failure ? ` · dernier échec : ${journal.last_failure.reason}` : ''}.`;
  const rivetDetail = !rivet
    ? 'Vérification du cluster et des Actors Atlas…'
    : rivet.selected
      ? 'Rivet est sélectionné pour les nouveaux événements du journal.'
      : 'Rivet est joignable, mais le journal de production ne l’utilise pas.';
  const upstashDetail = !upstash
    ? 'Vérification du cache partagé…'
    : `${upstash.selected ? 'Sélectionné pour le cache partagé' : 'Non sélectionné'} · ${upstash.configured ? 'identifiants présents' : 'identifiants absents'} · PING ${latency(upstash.latency_ms)}${upstash.failure_category ? ` · Échec : ${upstashStatusLabel(upstash.status, upstash.failure_category)}.` : '.'}`;

  return (
    <section className="database-health" data-settings-anchor="provider-health" aria-labelledby="provider-health-title">
      <header>
        <div>
          <p className="database-health__eyebrow">SURVEILLANCE · APPELS RÉELS EN LECTURE SEULE</p>
          <h2 id="provider-health-title">Rivet &amp; Upstash</h2>
          <p>Contrôle serveur des Actors Atlas (compteur, journal, démo SQLite et coordination des restaurations/sauvegardes) et du cache Redis. Aucun événement de test n’est écrit.</p>
        </div>
        <button type="button" className="secondary" disabled={busy} onClick={() => void refresh(() => mounted.current)}>
          <RefreshCw size={15} /> {busy ? 'Vérification…' : 'Actualiser'}
        </button>
      </header>

      <div className="database-health__grid">
        <article className="database-health__card">
          <div className="database-health__card-head">
            <span><Server size={17} /> Cluster Rivet</span>
            <strong>{statusLabel(rivet?.status)}</strong>
          </div>
          <p>{rivetDetail}</p>
          <p>Configuration : {rivet?.configured ? 'présente' : 'absente'} · liaison : {rivet?.selected ? 'active' : 'inactive'}.</p>
        </article>

        <article className="database-health__card">
          <div className="database-health__card-head">
            <span><Activity size={17} /> Actor counter</span>
            <strong>{statusLabel(counter?.status)}</strong>
          </div>
          <p>{counter?.status === 'healthy' ? `Lecture RPC réussie · ${latency(counter.latency_ms)}. Le compteur n’a pas été incrémenté.` : 'Lecture RPC de santé non confirmée.'}</p>
        </article>

        <article className="database-health__card">
          <div className="database-health__card-head">
            <span><ScrollText size={17} /> Actor journalBuffer</span>
            <strong>{statusLabel(journal?.status)}</strong>
          </div>
          <p>{journalDetail}</p>
          <p>{journal?.status === 'healthy' ? `Lecture RPC réussie · ${latency(journal.latency_ms)}.` : 'La lecture du statut de la file n’a pas répondu.'} {rivet?.selected ? 'Le Worker effectue le transfert planifié vers le puits configuré.' : 'Rivet n’est pas le backend de capture actif.'}</p>
        </article>

        <article className="database-health__card">
          <div className="database-health__card-head">
            <span><Database size={17} /> Actor demoHub</span>
            <strong>{statusLabel(demoHub?.status)}</strong>
          </div>
          <p>Base SQLite isolée pour les données métier fictives des sessions de démonstration.</p>
          <p>{demoHub?.status === 'healthy' ? `Lecture RPC réussie · ${latency(demoHub.latency_ms)}.` : 'L’Actor de la démo n’a pas répondu ou n’est pas enregistré dans Rivet.'}</p>
        </article>

        <article className="database-health__card">
          <div className="database-health__card-head">
            <span><Activity size={17} /> Actor restoreCoordinator</span>
            <strong>{statusLabel(restoreCoordinator?.status)}</strong>
          </div>
          <p>État durable et verrou de reprise pour les restaurations D1 et les sauvegardes planifiées. Le Worker consomme les tâches chaque minute.</p>
          <p>{restoreCoordinator?.status === 'healthy' ? `Lecture RPC réussie · ${latency(restoreCoordinator.latency_ms)} · schéma ${restoreCoordinator.schema ?? '—'}.` : 'Le coordinateur Rivet n’a pas répondu ou n’est pas enregistré.'}</p>
        </article>

        <article className="database-health__card">
          <div className="database-health__card-head">
            <span><Database size={17} /> Upstash Redis</span>
            <strong>{upstashStatusLabel(upstash?.status, upstash?.failure_category)}</strong>
          </div>
          <p>{upstashDetail}</p>
          <p>{upstash?.connected ? 'Connectivité HTTPS vérifiée par PING.' : 'La connexion au fournisseur n’est pas confirmée.'} Aucun secret n’est renvoyé au navigateur.</p>
        </article>
      </div>

      <div className="database-health__controls">
        <label><input type="checkbox" checked={autoRefresh} onChange={event => setAutoRefresh(event.target.checked)} /> Actualiser toutes les minutes pendant l’ouverture</label>
        <span>{health?.checked_at ? `Dernier contrôle : ${new Date(health.checked_at).toLocaleTimeString('fr-FR')}. ` : ''}Seuls les Actors Atlas enregistrés (counter, journalBuffer, demoHub, restoreCoordinator) sont sondés.</span>
      </div>
      {error && <p className="database-health__note" role="alert">{error}</p>}
    </section>
  );
}
