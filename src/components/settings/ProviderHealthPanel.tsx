import { useCallback, useEffect, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  CircleHelp,
  Database,
  QrCode,
  RefreshCw,
  ScrollText,
  Server,
  XCircle,
} from 'lucide-react';
import { api, type UpstashDiagnostic } from '../../api';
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
  wasmReady: boolean;
  scope: 'worker_isolate';
  hits: number;
  misses: number;
  errors: number;
  writes: number;
  write_errors: number;
  skipped_writes: number;
  last_failure?: {
    operation: 'generation_read' | 'generation_bump' | 'cache_read' | 'cache_write';
    category: string;
    at: string;
    diagnostic: UpstashDiagnostic;
  } | null;
};
type Health = {
  checked_at: string;
  cache?: CacheActivity;
  rivet: {
    selected: boolean;
    configured: boolean;
    connected: boolean;
    status: string;
    actors: {
      counter: ActorHealth;
      journalBuffer: ActorHealth;
      demoHub: ActorHealth;
      restoreCoordinator: ActorHealth;
      authQr: ActorHealth;
    };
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

type StatusTone = 'success' | 'warning' | 'error' | 'neutral';

function statusLabel(value?: string): string {
  if (value === 'connected' || value === 'healthy') return 'Connecté';
  if (value === 'partial') return 'Partiel';
  if (value === 'unreachable' || value === 'unavailable') return 'Indisponible';
  if (value === 'not_configured') return 'Non configuré';
  if (value === undefined) return 'Vérification…';
  return 'Inconnu';
}

function statusTone(value?: string): StatusTone {
  if (value === 'connected' || value === 'healthy') return 'success';
  if (value === 'partial') return 'warning';
  if (!value || value === 'not_configured') return 'neutral';
  return 'error';
}

function StatusBadge({ status, label }: { status?: string; label?: string }) {
  const tone = statusTone(status);
  const Icon = tone === 'success' ? CheckCircle2
    : tone === 'warning' ? AlertCircle
      : tone === 'error' ? XCircle
        : CircleHelp;
  return (
    <span className={`database-health__badge database-health__badge--${tone}`}>
      <Icon size={14} aria-hidden="true" />
      {label || statusLabel(status)}
    </span>
  );
}

function latency(value?: number | null): string {
  if (!Number.isFinite(value)) return '—';
  const milliseconds = Math.max(0, Number(value));
  return milliseconds < 1 ? '<1 ms' : `${Math.round(milliseconds)} ms`;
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
  protocol: 'protocole Redis',
  fetch: 'appel fetch HTTPS',
  upstash_http: 'réponse HTTP Upstash',
  response: 'lecture de la réponse',
};

const UPSTASH_FETCH_ERROR_NAMES: Record<string, string> = {
  AbortError: 'AbortError',
  TimeoutError: 'TimeoutError',
  TypeError: 'TypeError',
  NetworkError: 'NetworkError',
  Error: 'Error',
  OtherError: 'autre erreur',
  UnknownError: 'erreur inconnue',
};

function stripDisplayControlCharacters(value: string): string {
  let output = '';
  for (const character of value) {
    const codePoint = character.codePointAt(0) || 0;
    output += codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f) ? ' ' : character;
  }
  return output;
}

function displayFetchMessage(value?: string | null): string {
  if (typeof value !== 'string') return '';
  return stripDisplayControlCharacters(value
    .replace(/\bBearer[\t ]+(?!\[redacted\]|\[masqué\])[^\s,;"'<>)}\]]+/gi, 'Bearer [masqué]')
    .replace(/\bhttps?:\/\/[^\s"'<>`]+/gi, '[URL masquée]'))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function fetchErrorDetail(diagnostic?: UpstashDiagnostic): string {
  if (diagnostic?.stage !== 'fetch') return '';
  const safeName = diagnostic.errorName ? UPSTASH_FETCH_ERROR_NAMES[diagnostic.errorName] || 'autre erreur' : '';
  const message = displayFetchMessage(diagnostic.fetchMessage);
  return [safeName ? `classe fetch : ${safeName}` : '', message ? `message assaini : ${message}` : ''].filter(Boolean).join(' · ');
}

function invalidTokenDetail(diagnostic?: UpstashDiagnostic): string {
  if (diagnostic?.reason !== 'invalid_token_header_chars') return '';
  const byteLength = Number.isSafeInteger(diagnostic.tokenByteLength) && Number(diagnostic.tokenByteLength) >= 0
    ? `${Number(diagnostic.tokenByteLength)} octet(s)` : 'longueur inconnue';
  const position = Number.isSafeInteger(diagnostic.invalidCharacterPosition) && Number(diagnostic.invalidCharacterPosition) >= 0
    ? ` · premier caractère non autorisé à l’offset octet ${Number(diagnostic.invalidCharacterPosition)} (base 0)` : '';
  return `format du jeton invalide · ${byteLength}${position}`;
}

const UPSTASH_REASON_LABELS: Record<string, string> = {
  url_missing: 'URL absente des bindings Worker',
  url_invalid: 'URL absente ou non conforme au point REST Upstash HTTPS',
  token_missing: 'jeton absent des bindings Worker',
  token_masked: 'valeur masquée, non envoyée',
  invalid_token_header_chars: 'jeton contenant des caractères non autorisés dans l’en-tête HTTP',
  request_arguments_invalid: 'arguments de requête HTTP non valides avant fetch()',
  fetch_rejected: 'fetch() rejeté avant réponse HTTP',
  dns_lookup_failed: 'résolution DNS du point Upstash échouée',
  tls_handshake_failed: 'négociation TLS avec Upstash échouée',
  connection_refused: 'connexion refusée par le point Upstash',
  connection_reset: 'connexion interrompue avant réponse HTTP',
  network_unreachable: 'réseau ou route vers Upstash inaccessible',
  request_timeout: 'délai maximal de requête dépassé',
  upstream_http_error: 'réponse HTTP en erreur',
  auth_rejected: 'Upstash a refusé le jeton',
  redirect_rejected: 'redirection refusée pour protéger le jeton',
  redis_command_error: 'commande Redis refusée',
  invalid_response: 'réponse Redis non conforme',
  json_parse_failed: 'corps HTTP non JSON',
  cache_value_json_invalid: 'JSON du cache stocké invalide',
  response_read_failed: 'lecture du corps HTTP interrompue',
  response_too_large: 'corps HTTP au-delà de la limite',
  rust_core_unavailable: 'noyau Rust/WASM indisponible',
  command_build_failed: 'commande non construite',
  unknown_failure: 'échec non classifié',
};

function diagnosticDetail(diagnostic?: UpstashDiagnostic): string {
  if (!diagnostic) return '';
  const stage = diagnostic.stage ? UPSTASH_STAGE_LABELS[diagnostic.stage] || diagnostic.stage : '';
  const reason = diagnostic.reason ? UPSTASH_REASON_LABELS[diagnostic.reason] || diagnostic.reason : '';
  const fetchError = fetchErrorDetail(diagnostic);
  const tokenFormat = invalidTokenDetail(diagnostic);
  const source = diagnostic.credentialSource === 'worker_env' ? 'liaison Worker' : 'aucun jeton';
  const httpStatus = diagnostic.httpStatus == null ? '' : ` · HTTP ${diagnostic.httpStatus}`;
  const details = [stage, reason, tokenFormat, fetchError].filter(Boolean).join(' · ');
  return details ? `Diagnostic : ${details}${httpStatus} · source : ${source}.` : '';
}

function probeDetail(probe?: UpstashTokenProbe): string {
  if (!probe) return 'non vérifié';
  if (!probe.configured) {
    return diagnosticDetail(probe.diagnostic) || (probe.diagnostic.reason === 'token_masked' ? 'valeur masquée' : 'jeton absent ou URL non configurée');
  }
  if (!probe.attempted) return diagnosticDetail(probe.diagnostic) || 'non sondé';
  if (probe.connected) return `PING réussi · ${latency(probe.latency_ms)}`;
  const status = upstashStatusLabel(probe.status, probe.failure_category);
  const httpStatus = probe.diagnostic.httpStatus == null ? '' : ` · HTTP ${probe.diagnostic.httpStatus}`;
  const stage = probe.diagnostic.stage ? UPSTASH_STAGE_LABELS[probe.diagnostic.stage] || probe.diagnostic.stage : '';
  const reason = probe.diagnostic.reason ? UPSTASH_REASON_LABELS[probe.diagnostic.reason] || probe.diagnostic.reason : '';
  const fetchError = fetchErrorDetail(probe.diagnostic);
  const cause = [stage, reason, fetchError].filter(Boolean).join(' · ');
  const networkHint = probe.diagnostic.stage === 'fetch' && probe.diagnostic.reason === 'fetch_rejected'
    ? ' · aucune réponse HTTP : vérifier l’URL Worker, DNS/TLS et l’accès sortant ; ce résultat ne prouve pas un jeton refusé'
    : '';
  return `${status}${httpStatus}${cause ? ` · ${cause}` : ''}${networkHint}`;
}

function safeCount(value?: number): string {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? String(value) : '—';
}

const CACHE_OPERATION_LABELS: Record<NonNullable<CacheActivity['last_failure']>['operation'], string> = {
  generation_read: 'lecture de la génération',
  generation_bump: 'invalidation de génération',
  cache_read: 'lecture du cache',
  cache_write: 'écriture du cache',
};

function cacheActivityDetail(cache?: CacheActivity): string {
  if (!cache) return '';
  const backend = cache.backend === 'upstash' ? 'Upstash'
    : cache.backend === 'cloudflare_kv' ? 'Cloudflare KV'
      : 'mémoire locale';
  const protocol = cache.backend === 'upstash'
    ? ` Protocole actif : ${cache.wasmReady ? 'Rust/WASM' : 'TypeScript/JSON'}${cache.wasmReady ? '' : ' (repli)'}.`
    : '';
  const failure = cache.last_failure
    ? ` Dernier échec Upstash : ${CACHE_OPERATION_LABELS[cache.last_failure.operation]} · ${upstashStatusLabel(cache.last_failure.category, cache.last_failure.category)} · ${diagnosticDetail(cache.last_failure.diagnostic)} (${cache.last_failure.at}).`
    : '';
  return `Activité locale · ${backend} · hit ${safeCount(cache.hits)} · miss ${safeCount(cache.misses)} · erreurs ${safeCount(cache.errors)} · écritures fournisseur réussies ${safeCount(cache.writes)} · erreurs d’écriture ${safeCount(cache.write_errors)} · écritures ignorées ${safeCount(cache.skipped_writes)}. Compteurs de cet isolate Worker uniquement.${protocol}${failure}`;
}

type ActorCardProps = {
  icon: LucideIcon;
  title: string;
  description: string;
  actor?: ActorHealth;
  detail?: string;
  unavailable?: boolean;
};

function ActorCard({ icon: Icon, title, description, actor, detail, unavailable = false }: ActorCardProps) {
  const healthy = actor?.status === 'healthy';
  const status = actor?.status || (unavailable ? 'unavailable' : undefined);
  return (
    <article className={`database-health__actor-card${healthy ? ' is-healthy' : ''}`}>
      <div className="database-health__actor-heading">
        <span className="database-health__actor-icon"><Icon size={17} aria-hidden="true" /></span>
        <h4>{title}</h4>
        <StatusBadge status={status} label={unavailable && !actor ? 'Statut indisponible' : undefined} />
      </div>
      <p className="database-health__actor-description">{description}</p>
      <div className="database-health__actor-meta">
        <span>{healthy ? `Lecture RPC · ${latency(actor?.latency_ms)}` : 'Lecture RPC non confirmée'}</span>
        {actor?.schema != null && <span>Schéma {actor.schema}</span>}
      </div>
      {detail && <p className="database-health__actor-detail">{detail}</p>}
    </article>
  );
}

function CacheMetric({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="database-health__metric">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{hint}</small>
    </div>
  );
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
  const actors = rivet?.actors;
  const journal = actors?.journalBuffer;
  const upstash = health?.upstash;
  const cache = health?.cache;
  const healthUnavailable = !health && Boolean(error);
  const journalDetail = !journal
    ? 'Vérification de l’Actor de journal…'
    : Number.isSafeInteger(journal.pending_count) && Number(journal.pending_count) >= 0
      ? `${journal.pending_count} événement(s) en attente${journal.oldest_pending ? ` · le plus ancien ${new Date(journal.oldest_pending).toLocaleString('fr-FR')}` : ''}${journal.last_failure ? ` · dernier échec : ${journal.last_failure.reason}` : ''}.`
      : journal.status === 'unavailable'
        ? 'État de la file indisponible ; le nombre d’événements n’est pas confirmé.'
        : 'Le nombre d’événements en attente n’a pas été confirmé.';
  const rivetDetail = !rivet
    ? error ? 'Statut du cluster indisponible.' : 'Vérification du cluster et des Actors Atlas…'
    : rivet.selected
      ? 'Rivet est sélectionné pour les nouveaux événements du journal.'
      : 'Rivet est joignable, mais le journal de production ne l’utilise pas.';
  const upstashDetail = !upstash
    ? error ? 'Statut du cache indisponible.' : 'Vérification du cache partagé…'
    : `${upstash.selected ? 'Sélectionné pour le cache partagé' : 'Non sélectionné'} · configuration lecture/écriture ${upstash.configured ? 'complète' : 'incomplète'} · PING ${upstash.connected ? latency(upstash.latency_ms) : 'non confirmé'}${upstash.failure_category ? ` · Échec : ${upstashStatusLabel(upstash.status, upstash.failure_category)}.` : '.'}`;
  const upstashProbeDetail = upstash?.probes
    ? `Sondes : lecture/écriture — ${probeDetail(upstash.probes.read_write)} · lecture seule — ${probeDetail(upstash.probes.read_only)}.`
    : '';
  const upstashDiagnostic = diagnosticDetail(upstash?.diagnostic);
  const cacheActivity = cacheActivityDetail(cache);
  const upstashReadFallbackNote = upstash?.readTokenMode === 'fallback_rw'
    ? 'Mode de lecture : repli sur le jeton lecture/écriture (jeton lecture seule absent ou vide).'
    : '';
  const upstashBadgeStatus = cache?.last_failure?.category || (upstash?.connected ? 'connected' : upstash?.failure_category || upstash?.status || (error ? 'unavailable' : undefined));
  const upstashBadgeLabel = cache?.last_failure
    ? `Échec du cache · ${upstashStatusLabel(cache.last_failure.category, cache.last_failure.category)}`
    : !upstash && error ? 'Statut indisponible' : upstash ? upstashStatusLabel(upstash.status, upstash.failure_category) : 'Vérification…';
  const upstashTone = statusTone(upstashBadgeStatus);
  const protocolMetric = !upstash
    ? { value: !health ? error ? '—' : '…' : '—', hint: !health && !error ? 'vérification' : 'statut indisponible' }
    : !upstash.selected
      ? { value: '—', hint: 'Upstash non sélectionné' }
      : !upstash.configured
        ? { value: '—', hint: 'configuration incomplète' }
        : !cache
          ? { value: '—', hint: 'diagnostic indisponible' }
          : cache.wasmReady
            ? { value: 'WASM', hint: 'Rust/WASM actif' }
            : { value: 'JSON', hint: 'repli TypeScript/JSON' };
  const upstashMetrics = [
    { label: 'PING', value: !health ? error ? '—' : '…' : upstash?.connected ? latency(upstash.latency_ms) : upstash?.probes?.read_write?.attempted ? 'Échec' : '—', hint: !health ? error ? 'statut indisponible' : 'vérification' : upstash?.connected ? 'REST confirmé' : 'connexion non confirmée' },
    { label: 'Protocole', ...protocolMetric },
    { label: 'Hits', value: cache ? safeCount(cache.hits) : health ? '—' : error ? '—' : '…', hint: cache ? 'cache local' : health ? 'aucune mesure' : 'vérification' },
    { label: 'Misses', value: cache ? safeCount(cache.misses) : health ? '—' : error ? '—' : '…', hint: cache ? 'cache local' : health ? 'aucune mesure' : 'vérification' },
    { label: 'Écritures OK', value: cache ? safeCount(cache.writes) : health ? '—' : error ? '—' : '…', hint: cache ? 'fournisseur' : health ? 'aucune mesure' : 'vérification' },
    { label: 'Erreurs', value: cache ? safeCount(cache.errors) : health ? '—' : error ? '—' : '…', hint: cache ? 'cache local' : health ? 'aucune mesure' : 'vérification' },
    { label: 'Échecs d’écriture', value: cache ? safeCount(cache.write_errors) : health ? '—' : error ? '—' : '…', hint: cache ? 'fournisseur' : health ? 'aucune mesure' : 'vérification' },
  ];
  const healthyActorCount = [
    actors?.counter,
    actors?.journalBuffer,
    actors?.demoHub,
    actors?.restoreCoordinator,
    actors?.authQr,
  ].filter(actor => actor?.status === 'healthy').length;

  return (
    <section className="database-health" data-settings-anchor="provider-health" aria-labelledby="provider-health-title" aria-busy={busy}>
      <header className="database-health__header">
        <div className="database-health__intro">
          <p className="database-health__eyebrow">SURVEILLANCE · SONDAGES EN LECTURE SEULE</p>
          <h2 id="provider-health-title">Rivet &amp; Upstash</h2>
          <p>État du cluster Atlas et du cache Redis partagé. Les sondes ne modifient ni compteur, ni journal, ni session QR.</p>
        </div>
        <button type="button" className="secondary database-health__refresh" disabled={busy} onClick={() => void refresh(() => mounted.current)}>
          <RefreshCw size={15} className={busy ? 'database-health__spin' : undefined} />
          {busy ? 'Vérification…' : 'Actualiser'}
        </button>
      </header>

      <section className={`database-health__cluster database-health__cluster--${statusTone(rivet?.status)}`} aria-labelledby="rivet-cluster-title">
        <div className="database-health__cluster-heading">
          <div className="database-health__cluster-title">
            <span className="database-health__cluster-icon"><Server size={19} aria-hidden="true" /></span>
            <div>
              <p className="database-health__section-kicker">CLUSTER RIVET</p>
              <h3 id="rivet-cluster-title">Actors Atlas</h3>
              <p>{rivetDetail}</p>
            </div>
          </div>
          <div className="database-health__cluster-status">
            <StatusBadge status={rivet?.status || (!rivet && error ? 'unavailable' : undefined)} label={!rivet && error ? 'Statut indisponible' : undefined} />
            {rivet && <span>{healthyActorCount}/5 sondes OK</span>}
          </div>
        </div>
        <div className="database-health__cluster-meta">
          <span>{rivet ? `Configuration ${rivet.configured ? 'présente' : 'absente'}` : error ? 'Configuration indisponible' : 'Vérification de la configuration…'}</span>
          <span>{rivet ? `Journal ${rivet.selected ? 'sélectionné' : 'non sélectionné'}` : error ? 'Journal non vérifié' : 'Vérification du journal…'}</span>
        </div>

        <div className="database-health__actor-grid">
          <ActorCard
            icon={Activity}
            title="Actor counter"
            description="Lecture du compteur de démonstration, sans incrémentation."
            actor={actors?.counter}
            unavailable={healthUnavailable}
          />
          <ActorCard
            icon={ScrollText}
            title="Actor journalBuffer"
            description="File chiffrée des événements destinée au puits configuré."
            actor={actors?.journalBuffer}
            unavailable={healthUnavailable}
            detail={journalDetail}
          />
          <ActorCard
            icon={Database}
            title="Actor demoHub"
            description="SQLite isolé pour les données métier fictives des sessions de démonstration."
            actor={actors?.demoHub}
            unavailable={healthUnavailable}
          />
          <ActorCard
            icon={Activity}
            title="Actor restoreCoordinator"
            description="État durable et verrous des restaurations D1 et sauvegardes planifiées."
            actor={actors?.restoreCoordinator}
            unavailable={healthUnavailable}
          />
          <ActorCard
            icon={QrCode}
            title="Actor authQr"
            description="Sessions de connexion QR et échanges sécurisés entre appareils."
            actor={actors?.authQr}
            unavailable={healthUnavailable}
          />
        </div>
      </section>

      <section className={`database-health__upstash database-health__upstash--${upstashTone}`} aria-labelledby="upstash-title">
        <div className="database-health__upstash-heading">
          <div className="database-health__upstash-title">
            <span className="database-health__upstash-icon"><Database size={19} aria-hidden="true" /></span>
            <div>
              <p className="database-health__section-kicker">CACHE PARTAGÉ</p>
              <h3 id="upstash-title">Upstash Redis</h3>
            </div>
          </div>
          <StatusBadge status={upstashBadgeStatus} label={upstashBadgeLabel} />
        </div>

        <div className="database-health__upstash-summary">
          <p>{!upstash
            ? error ? 'Le statut du cache partagé n’a pas pu être chargé.' : 'Vérification de la connexion au cache partagé…'
            : upstash.connected
              ? 'PING réussi : le point REST Redis répond. Les compteurs ci-dessous montrent séparément l’activité réelle de cet isolate.'
              : upstash.selected
                ? 'Le cache partagé est sélectionné, mais la connexion lecture/écriture n’est pas confirmée.'
                : 'Le cache Upstash n’est pas sélectionné pour les lectures et écritures partagées.'}</p>
          <div className="database-health__chips">
            <span className={upstash?.selected ? 'is-selected' : ''}>{upstash ? upstash.selected ? 'Cache sélectionné' : 'Cache non sélectionné' : error ? 'Sélection indisponible' : 'Vérification…'}</span>
            <span>{upstash ? upstash.configured ? 'Configuration complète' : 'Configuration incomplète' : error ? 'Configuration indisponible' : 'Vérification…'}</span>
            <span>{upstashDetail}</span>
          </div>
        </div>

        {upstash?.selected && !upstash.connected && (
          <div className="database-health__alert" role="status">
            <AlertCircle size={17} aria-hidden="true" />
            <div><strong>Connexion non confirmée.</strong><span>Ouvrez le diagnostic pour voir l’étape en échec. Aucun secret n’est affiché.</span></div>
          </div>
        )}

        <div className="database-health__metrics" aria-label="Activité du cache">
          {upstashMetrics.map(metric => <CacheMetric key={metric.label} {...metric} />)}
        </div>
        <p className="database-health__footnote">Compteurs de cet isolate Worker uniquement. Un PING réussi ne garantit pas qu’une écriture a été effectuée.</p>

        <details className="database-health__details" open={Boolean(upstash && !upstash.connected) || Boolean(cache?.last_failure)}>
          <summary><span>Diagnostic, sondes et détails</span><span className="database-health__details-hint">Données sans secret</span></summary>
          <div className="database-health__diagnostics">
            {upstashProbeDetail && <p>{upstashProbeDetail}</p>}
            {upstashReadFallbackNote && <p>{upstashReadFallbackNote}</p>}
            {upstashDiagnostic && <p>{upstashDiagnostic}</p>}
            {cacheActivity && <p>{cacheActivity}</p>}
            <p>Aucun jeton, URL ni stack n’est affiché ; seul le message fetch assaini (sans URL ni valeur Bearer) peut apparaître.</p>
          </div>
        </details>
      </section>

      <div className="database-health__controls">
        <label><input type="checkbox" checked={autoRefresh} onChange={event => setAutoRefresh(event.target.checked)} /> Actualiser toutes les minutes pendant l’ouverture</label>
        <span>{health?.checked_at ? `Dernier contrôle : ${new Date(health.checked_at).toLocaleTimeString('fr-FR')}. ` : ''}Sondes de lecture : counter, journalBuffer, demoHub, restoreCoordinator et authQr.</span>
      </div>
      {error && <p className="database-health__note" role="alert">{error}{health ? ' Les états et compteurs affichés proviennent du dernier contrôle réussi et ne confirment pas la situation actuelle.' : ''}</p>}
    </section>
  );
}
