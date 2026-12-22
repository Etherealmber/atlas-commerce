import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, Database, RefreshCw, ShieldCheck, ScrollText, Sparkles } from 'lucide-react';
import { api } from '../../api';
import './database-health.css';

type State = {
  d1: string;
  d1Detail: string;
  d1Loading: boolean;
  journal: string;
  journalDetail: string;
  journalLoading: boolean;
  agent: string;
  agentDetail: string;
  agentLoading: boolean;
  ai: string;
  aiDetail: string;
  aiLoading: boolean;
  checked: string;
};
type HealthCardProps = {
  label: string;
  icon: typeof Database;
  status: string;
  detail: string;
  loading: boolean;
};

const initial: State = {
  d1: 'Vérification…', d1Detail: '', d1Loading: true,
  journal: 'Vérification…', journalDetail: '', journalLoading: true,
  agent: 'Vérification…', agentDetail: '', agentLoading: true,
  ai: 'Vérification…', aiDetail: '', aiLoading: true,
  checked: '',
};

function toneFor(status: string, loading: boolean): 'success' | 'warning' | 'error' | 'neutral' {
  if (loading) return 'neutral';
  if (status === 'Lecture vérifiée') return 'success';
  if (status === 'À vérifier' || status === 'État partiel') return 'warning';
  if (status === 'Indisponible') return 'error';
  return 'neutral';
}

function HealthCard({ label, icon: Icon, status, detail, loading }: HealthCardProps) {
  const tone = toneFor(status, loading);
  return (
    <article className={`database-status__card database-status__card--${tone}`} aria-busy={loading}>
      <div className="database-status__card-head">
        <span className="database-status__card-title"><Icon size={17} aria-hidden="true" />{label}</span>
        <strong className={`database-status__badge database-status__badge--${tone}`} role="status">{status}</strong>
      </div>
      {detail ? <p className="database-status__card-detail">{detail}</p> : (
        <div className="database-status__card-skeleton" aria-label="Chargement des détails" />
      )}
    </article>
  );
}

export default function DatabaseHealth({ onNavigate }: { onNavigate?: (tab: string, id?: string) => void }) {
  const [state, setState] = useState<State>(initial);
  const [busy, setBusy] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const mounted = useRef(false);
  const running = useRef(false);
  const refreshGeneration = useRef(0);

  const refresh = useCallback(async (alive: () => boolean) => {
    if (running.current) return;
    running.current = true;
    const generation = ++refreshGeneration.current;
    const current = () => alive() && generation === refreshGeneration.current;
    setBusy(true);

    const tasks = [
      (async () => {
        try {
          const health = await api.getSystemHealth();
          if (!current()) return;
          const available = health.data?.d1 === true;
          setState(prev => ({
            ...prev,
            d1: available ? 'Lecture vérifiée' : 'Indisponible',
            d1Detail: available
              ? 'Test SELECT 1 uniquement. Les écritures et sauvegardes ne sont pas vérifiées.'
              : 'Le contrôle D1 a répondu sans confirmer SELECT 1.',
            d1Loading: false,
          }));
        } catch {
          if (current()) setState(prev => ({ ...prev, d1: 'Indisponible', d1Detail: 'Le contrôle D1 n’a pas répondu.', d1Loading: false }));
        }
      })(),
      (async () => {
        try {
          const mode = (await api.getJournalMode()).data?.mode;
          if (!current()) return;
          if (mode === 'supabase') {
            setState(prev => ({ ...prev, journal: 'À vérifier', journalDetail: 'Mode Supabase configuré ; vérification de l’état de la file…', journalLoading: true }));
            try {
              const queue = (await api.getJournalBufferStatus()).data;
              if (!current()) return;
              const count = typeof queue.pending_count === 'number' ? queue.pending_count : queue.pending_at_least;
              const countKnown = Number.isSafeInteger(count) && Number(count) >= 0;
              const backend = queue.backend === 'rivet' ? 'Rivet' : 'inconnu';
              const transfer = queue.scheduled_drain === 'every-15-minutes'
                ? 'Drain Worker planifié toutes les 15 min.'
                : 'Drain Worker planifié.';
              const detail = countKnown
                ? `Backend actif : ${backend}. File : ${count}${queue.has_more ? '+' : ''} événement(s) en attente. ${transfer}${queue.config_valid === false ? ' Configuration invalide.' : ''}${queue.last_failure ? ' Un échec récent de transfert est signalé.' : ''} La lecture ne vérifie pas toutes les écritures ni la livraison.`
                : `Backend actif : ${backend}. Le nombre d’événements n’a pas été confirmé. ${transfer} La lecture ne vérifie pas la livraison.`;
              const status = !countKnown || queue.config_valid === false || queue.last_failure || queue.backend !== 'rivet'
                ? 'À vérifier'
                : 'Lecture vérifiée';
              setState(prev => ({ ...prev, journal: status, journalDetail: detail, journalLoading: false }));
            } catch {
              if (current()) setState(prev => ({ ...prev, journal: 'État partiel', journalDetail: 'Mode Supabase configuré, mais état de la file indisponible.', journalLoading: false }));
            }
            return;
          }
          const journal = mode === 'r2' ? 'R2 sélectionné' : mode === 'legacy' ? 'D1 historique' : 'Inconnu';
          const journalDetail = mode === 'r2'
            ? 'Archivage R2 sélectionné. Ce statut ne prouve pas qu’un événement a été livré ou restauré.'
            : mode === 'legacy'
              ? 'Journal historique D1 sélectionné. Les écritures et l’archivage ne sont pas vérifiés par cette lecture.'
              : 'Le mode de journal renvoyé n’est pas reconnu.';
          setState(prev => ({ ...prev, journal, journalDetail, journalLoading: false }));
        } catch {
          if (current()) setState(prev => ({ ...prev, journal: 'Indisponible', journalDetail: 'Impossible de lire la configuration du journal.', journalLoading: false }));
        }
      })(),
      (async () => {
        try {
          const agent = (await api.probeAgentStorage()).data;
          if (!current()) return;
          const agentState = agent.selected_storage === 'r2' ? 'R2 sélectionné'
            : agent.key_self_test === 'pass' && agent.read_rpc === 'pass' && agent.list_rpc === 'pass'
              ? 'Lecture vérifiée'
              : 'À vérifier';
          const detail = `Stockage sélectionné : ${agent.selected_storage || 'inconnu'}. Clé : ${agent.key_self_test === 'pass' ? 'autotest réussi' : 'non vérifiée ou en échec'} ; lecture RPC : ${agent.read_rpc === 'pass' ? 'réussie' : agent.read_rpc === 'fail' ? 'échec' : 'non vérifiée'} ; liste RPC : ${agent.list_rpc === 'pass' ? 'réussie' : agent.list_rpc === 'fail' ? 'échec' : 'non vérifiée'}. Les écritures, images et clés antérieures ne sont pas vérifiées.`;
          setState(prev => ({ ...prev, agent: agentState, agentDetail: detail, agentLoading: false }));
        } catch {
          if (current()) setState(prev => ({ ...prev, agent: 'Indisponible', agentDetail: 'Diagnostic de lecture indisponible.', agentLoading: false }));
        }
      })(),
      (async () => {
        try {
          const assist = (await api.assistStatus()).data;
          if (!current()) return;
          setState(prev => ({
            ...prev,
            ai: assist?.configured ? 'Configuré' : 'Non configuré',
            aiDetail: assist?.configured ? 'Configuration présente ; un appel au modèle n’a pas été vérifié.' : 'Aucune configuration IA active n’a été confirmée.',
            aiLoading: false,
          }));
        } catch {
          if (current()) setState(prev => ({ ...prev, ai: 'Indisponible', aiDetail: 'Configuration du service IA indisponible.', aiLoading: false }));
        }
      })(),
    ];

    try { await Promise.all(tasks); }
    finally {
      if (generation === refreshGeneration.current) running.current = false;
      if (current()) {
        setState(prev => ({ ...prev, checked: new Date().toLocaleTimeString() }));
        setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh(() => mounted.current);
    return () => { mounted.current = false; refreshGeneration.current++; running.current = false; };
  }, [refresh]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void refresh(() => mounted.current);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, refresh]);

  const loading = state.d1Loading || state.journalLoading || state.agentLoading || state.aiLoading;
  const cards: HealthCardProps[] = [
    { label: 'Base principale · D1', icon: Database, status: state.d1, detail: state.d1Detail, loading: state.d1Loading },
    { label: 'Journal · Supabase / archive', icon: ScrollText, status: state.journal, detail: state.journalDetail, loading: state.journalLoading },
    { label: 'Atlas Agent · stockage', icon: ShieldCheck, status: state.agent, detail: state.agentDetail, loading: state.agentLoading },
    { label: 'Service IA · configuration', icon: Sparkles, status: state.ai, detail: state.aiDetail, loading: state.aiLoading },
  ];

  return (
    <section className="database-status" data-settings-anchor="database-health" aria-labelledby="database-status-title" aria-busy={busy || loading}>
      <header className="database-status__header">
        <div className="database-status__intro">
          <p className="database-status__eyebrow">SURVEILLANCE · LECTURE SEULE</p>
          <h2 id="database-status-title">Base de données</h2>
          <p>État des services et des connexions, sans migration ni modification des données.</p>
        </div>
        <button type="button" className="secondary database-status__refresh" disabled={busy} onClick={() => void refresh(() => mounted.current)}>
          <RefreshCw size={15} className={busy ? 'database-status__spin' : undefined} />
          {busy ? 'Actualisation…' : 'Actualiser'}
        </button>
      </header>

      <div className="database-status__grid" aria-live="polite">
        {cards.map(card => <HealthCard key={card.label} {...card} />)}
      </div>

      <div className="database-status__controls">
        <label><input type="checkbox" checked={autoRefresh} onChange={event => setAutoRefresh(event.target.checked)} /> Actualiser toutes les minutes pendant l’ouverture</label>
        <span>Les contrôles restent en lecture seule ; le réglage ne s’applique qu’à cette page.</span>
      </div>

      {onNavigate && <section className="database-status__actions" aria-label="Gestion et diagnostic">
        <div className="database-status__actions-copy">
          <h3>Gestion et diagnostic</h3>
          <p>Ouvrez les outils existants pour examiner ou gérer vos données. Aucune opération n’est lancée automatiquement.</p>
        </div>
        <div className="database-status__action-buttons">
          <button type="button" className="secondary" onClick={() => onNavigate('database', 'backup')}><Archive size={14} aria-hidden="true" /><span>Sauvegarde et restauration</span></button>
          <button type="button" className="secondary" onClick={() => onNavigate('audit')}><ScrollText size={14} aria-hidden="true" /><span>Journal d’audit</span></button>
          <button type="button" className="secondary" onClick={() => onNavigate('agent')}><Sparkles size={14} aria-hidden="true" /><span>Paramètres Atlas Agent</span></button>
        </div>
      </section>}
      <p className="database-status__note" role="status">
        {busy && state.checked
          ? `Actualisation en cours ; dernières valeurs chargées à ${state.checked}. `
          : state.checked ? `Dernière vérification : ${state.checked}. ` : loading ? 'Chargement des contrôles restants… ' : 'Contrôles terminés. '}
        Ces contrôles ne prouvent pas l’intégrité ou la récupération des sauvegardes.
      </p>
    </section>
  );
}
