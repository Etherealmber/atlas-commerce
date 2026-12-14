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
type UpstashDiagnostic = {
  stage: string | null;
  httpStatus: number | null;
  credentialSource: 'worker_env' | 'none';
  reason: string | null;
};
type UpstashTokenProbe = {
  configured: boolean;
  attempted: boolean;
  connected: boolean | null;
  status: string;
  failure_category: string | null;
  latency_ms: number | null;
  diagnostic: UpstashDiagnostic;
};
type CacheActivity = {
  backend: 'upstash' | 'cloudflare_kv' | 'memory';
  scope: 'worker_isolate';
  hits: number;
  misses: number;
  errors: number;
  writes: number;
  write_errors: number;
  skipped_writes: number;
};
type Health = {
  checked_at: string;
  cache?: CacheActivity;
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
    credential_source?: 'worker_env' | 'none';
    readTokenMode?: 'readonly' | 'fallback_rw' | 'unavailable';
    diagnostic?: UpstashDiagnostic;
    probes?: { read_write: UpstashTokenProbe; read_only: UpstashTokenProbe };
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

const UPSTASH_STAGE_LABELS: Record<string, string> = {
  configuration: 'configuration Worker',
  protocol: 'protocole Rust/WASM',
  fetch: 'appel fetch HTTPS',
  upstash_http: 'réponse HTTP Upstash',
  response: 'lecture de la réponse',
};

const UPSTASH_REASON_LABELS: Record<string, string> = {
  url_missing: 'URL absente des bindings Worker',
  url_invalid: 'URL absente ou non conforme au point REST Upstash HTTPS',
  token_missing: 'jeton absent des bindings Worker',
  token_masked: 'valeur masquée, non envoyée',
  fetch_rejected: 'fetch() rejeté avant réponse HTTP',
  request_timeout: 'délai maximal de requête dépassé',
  upstream_http_error: 'réponse HTTP en erreur',
  auth_rejected: 'Upstash a refusé le jeton',
  redirect_rejected: 'redirection refusée pour protéger le jeton',
  redis_command_error: 'commande PING refusée par Redis',
  invalid_response: 'réponse Redis non conforme',
  json_parse_failed: 'corps HTTP non JSON',
  response_read_failed: 'lecture du corps HTTP interrompue',
  response_too_large: 'corps HTTP au-delà de la limite',
  rust_core_unavailable: 'noyau Rust/WASM indisponible',
  command_build_failed: 'commande non construite',
  unknown_failure: 'échec non classifié',
};

function latency(value?: number | null): string {
  if (!Number.isFinite(value)) return '—';
  const milliseconds = Math.max(0, Number(value));
  return milliseconds < 1 ? '<1 ms' : `${Math.round(milliseconds)} ms`;
}

function diagnosticDetail(diagnostic?: UpstashDiagnostic): string {
  if (!diagnostic) return '';
  const stage = diagnostic.stage ? UPSTASH_STAGE_LABELS[diagnostic.stage] || diagnostic.stage : '';
  const reason = diagnostic.reason ? UPSTASH_REASON_LABELS[diagnostic.reason] || diagnostic.reason : '';
  const source = diagnostic.credentialSource === 'worker_env' ? 'liaison Worker' : 'aucun jeton';
  const httpStatus = diagnostic.httpStatus == null ? '' : ` · HTTP ${diagnostic.httpStatus}`;
  const details = [stage, reason].filter(Boolean).join(' · ');
  return details ? `Diagnostic : ${details}${httpStatus} · source : ${source}.` : '';
}

function probeDetail(probe?: UpstashTokenProbe): string {
  if (!probe) return 'non vérifié';
  if (!probe.configured) {
    return probe.diagnostic.reason === 'token_masked' ? 'valeur masquée' : 'jeton absent ou URL non configurée';
  }
  if (!probe.attempted) return diagnosticDetail(probe.diagnostic) || 'non sondé';
  if (probe.connected) return `PING réussi · ${latency(probe.latency_ms)}`;
  const status = upstashStatusLabel(probe.status, probe.failure_category);
  const httpStatus = probe.diagnostic.httpStatus == null ? '' : ` · HTTP ${probe.diagnostic.httpStatus}`;
  const stage = probe.diagnostic.stage ? UPSTASH_STAGE_LABELS[probe.diagnostic.stage] || probe.diagnostic.stage : '';
  const reason = probe.diagnostic.reason ? UPSTASH_REASON_LABELS[probe.diagnostic.reason] || probe.diagnostic.reason : '';
  const cause = [stage, reason].filter(Boolean).join(' · ');
  return `${status}${httpStatus}${cause ? ` · ${cause}` : ''}`;
}

function cacheActivityDetail(cache?: CacheActivity): string {
  if (!cache) return '';
  const backend = cache.backend === 'upstash' ? 'Upstash'
    : cache.backend === 'cloudflare_kv' ? 'Cloudflare KV'
      : 'mémoire locale';
  const count = (value: number) => Number.isSafeInteger(value) && value >= 0 ? String(value) : '—';
  return `Activité locale · ${backend} · hit ${count(cache.hits)} · miss ${count(cache.misses)} · erreurs ${count(cache.errors)} · écritures fournisseur réussies ${count(cache.writes)} · erreurs d’écriture ${count(cache.write_errors)} · écritures ignorées ${count(cache.skipped_writes)}. Compteurs de cet isolate Worker uniquement.`;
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
    : `${upstash.selected ? 'Sélectionné pour le cache partagé' : 'Non sélectionné'} · configuration lecture/écriture ${upstash.configured ? 'complète' : 'incomplète'} · PING ${latency(upstash.latency_ms)}${upstash.failure_category ? ` · Échec : ${upstashStatusLabel(upstash.status, upstash.failure_category)}.` : '.'}`;
  const upstashProbeDetail = upstash?.probes
    ? `Sondes : lecture/écriture — ${probeDetail(upstash.probes.read_write)} · lecture seule — ${probeDetail(upstash.probes.read_only)}.`
    : '';
  const upstashDiagnostic = diagnosticDetail(upstash?.diagnostic);
  const cacheActivity = cacheActivityDetail(health?.cache);
  const upstashReadFallbackNote = upstash?.readTokenMode === 'fallback_rw'
    ? 'Mode de lecture : repli sur le jeton lecture/écriture (jeton lecture seule absent ou vide).'
    : '';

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
          <p>{upstash?.connected ? 'PING lecture/écriture vérifié ; la durée indique le trajet de la requête REST et de sa réponse.' : 'La connexion du cache lecture/écriture n’est pas confirmée.'} Aucun secret n’est renvoyé au navigateur.</p>
          {upstashProbeDetail && <p>{upstashProbeDetail}</p>}
          {cacheActivity && <p>{cacheActivity}</p>}
          {upstashReadFallbackNote && <p>{upstashReadFallbackNote}</p>}
          {upstashDiagnostic && <p>{upstashDiagnostic}</p>}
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
