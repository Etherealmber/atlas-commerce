import { useCallback, useEffect, useRef, useState } from 'react';
import { Database, RefreshCw, ShieldCheck, ScrollText } from 'lucide-react';
import { api } from '../../api';
import './database-health.css';

type State = { d1: string; d1Detail: string; journal: string; journalDetail: string; agent: string; agentDetail: string; checked: string };
const initial: State = { d1:'Vérification…', d1Detail:'', journal:'Vérification…', journalDetail:'', agent:'Vérification…', agentDetail:'', checked:'' };
export default function DatabaseHealth({ onNavigate }: { onNavigate?: (tab: string, id?: string) => void }) {
  const [state, setState] = useState<State>(initial);
  const [busy, setBusy] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const mounted = useRef(false);
  const running = useRef(false);
  const refresh = useCallback(async (alive: () => boolean) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    const [health, mode, agent, ai] = await Promise.allSettled([api.getSystemHealth(), api.getJournalMode(), api.probeAgentStorage(), api.assistStatus()]);
    let journal = 'Indisponible', journalDetail = 'Impossible de lire la configuration du journal.';
    if (mode.status === 'fulfilled') {
      const kind = mode.value.data?.mode;
      journal = kind === 'supabase' ? 'Supabase configuré' : kind === 'r2' ? 'Archivage R2' : kind === 'legacy' ? 'D1 historique' : 'Inconnu';
      journalDetail = 'Le mode seul ne confirme pas la livraison des événements.';
      if (kind === 'supabase') {
        try {
          const queue = (await api.getJournalBufferStatus()).data;
          const backend = queue.backend === 'rivet' ? 'Rivet' : 'Cloudflare';
          const count = typeof queue.pending_count === 'number' ? queue.pending_count : queue.pending_at_least;
          const transfer = queue.backend === 'rivet'
            ? 'Consommateur Worker planifié toutes les 15 min.'
            : queue.alarm_scheduled ? 'Alarme de livraison programmée.' : 'Aucune alarme de livraison programmée.';
          const legacy = queue.legacy_queue && typeof queue.legacy_queue.pending_at_least === 'number'
            ? ` Ancienne file Cloudflare : au moins ${queue.legacy_queue.pending_at_least}${queue.legacy_queue.has_more ? '+' : ''} événement(s).`
            : '';
          journalDetail = `Backend actif : ${backend}. File : ${count}${queue.has_more ? '+' : ''} événement(s) en attente. ${transfer}${legacy}${queue.config_valid === false ? ' Configuration invalide.' : ''}${queue.last_failure ? ' Un échec récent de transfert est signalé.' : ''} La lecture ne vérifie pas toutes les écritures.`;
          if (queue.config_valid === false || queue.last_failure || (queue.backend === 'rivet' && queue.legacy_queue?.available === false)) journal = 'À vérifier';
        } catch { journal = 'État partiel'; journalDetail = 'Mode Supabase configuré, mais état de la file indisponible.'; }
      }
    }
    const a = agent.status === 'fulfilled' ? agent.value.data : null;
    const agentState = !a ? 'Indisponible' : a.selected_storage === 'r2' ? 'R2 sélectionné' : a.key_self_test === 'pass' && a.read_rpc === 'pass' && a.list_rpc === 'pass' ? 'Lecture vérifiée' : 'À vérifier';
    const agentDetail = !a ? 'Diagnostic de lecture indisponible.' : `Stockage sélectionné : ${a.selected_storage || 'inconnu'}. Clé : ${a.key_self_test === 'pass' ? 'autotest réussi' : 'non vérifiée ou en échec'} ; lecture RPC : ${a.read_rpc === 'pass' ? 'réussie' : a.read_rpc === 'fail' ? 'échec' : 'non vérifiée'} ; liste RPC : ${a.list_rpc === 'pass' ? 'réussie' : a.list_rpc === 'fail' ? 'échec' : 'non vérifiée'}. Les écritures, images et clés antérieures ne sont pas vérifiées.`;
    const aiDetail = ai.status === 'fulfilled' ? ai.value.data?.configured ? 'Service IA configuré ; appel au modèle non vérifié.' : 'Service IA non configuré.' : 'Configuration du service IA indisponible.';
    running.current = false;
    if (!alive()) return;
    setState({ d1: health.status === 'fulfilled' ? health.value.data?.d1 ? 'Lecture vérifiée' : 'Indisponible' : 'Indisponible', d1Detail: health.status === 'fulfilled' ? 'Test SELECT 1 uniquement. Les écritures et sauvegardes ne sont pas vérifiées.' : 'Le contrôle D1 n’a pas répondu.', journal, journalDetail, agent:agentState, agentDetail: `${agentDetail} ${aiDetail}`, checked:new Date().toLocaleTimeString() });
    setBusy(false);
  }, []);
  useEffect(() => { mounted.current = true; void refresh(() => mounted.current); return () => { mounted.current = false; }; }, [refresh]);
  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') void refresh(() => mounted.current); }, 60_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, refresh]);
  return <section className="database-health" data-settings-anchor="database-health">
    <header><div><p className="database-health__eyebrow">SURVEILLANCE · LECTURE SEULE</p><h2>Base de données</h2><p>État des services et des connexions, sans migration ni modification des données.</p></div><button type="button" className="secondary" disabled={busy} onClick={() => void refresh(() => mounted.current)}><RefreshCw size={15} /> {busy ? 'Actualisation…' : 'Actualiser'}</button></header>
    <div className="database-health__grid">{[
      { label:'Base principale · D1', icon:Database, status:state.d1, detail:state.d1Detail },
      { label:'Journal · Supabase / archive', icon:ScrollText, status:state.journal, detail:state.journalDetail },
      { label:'Atlas Agent · stockage', icon:ShieldCheck, status:state.agent, detail:state.agentDetail },
    ].map(({label, icon:Icon, status, detail}) => <article className="database-health__card" key={label}><div className="database-health__card-head"><span><Icon size={17} /> {label}</span><strong>{status}</strong></div><p>{detail || 'Chargement des informations…'}</p></article>)}</div>
    <div className="database-health__controls">
      <label><input type="checkbox" checked={autoRefresh} onChange={event => setAutoRefresh(event.target.checked)} /> Actualiser toutes les minutes pendant l’ouverture</label>
      <span>Les contrôles restent en lecture seule ; le réglage ne s’applique qu’à cette page.</span>
    </div>
    {onNavigate && <section className="database-health__actions" aria-label="Gestion et diagnostic">
      <div><h3>Gestion et diagnostic</h3><p>Ouvrez les outils existants pour examiner ou gérer vos données. Aucune opération n’est lancée automatiquement.</p></div>
      <div className="database-health__action-buttons">
        <button type="button" className="secondary" onClick={() => onNavigate('database', 'backup')}>Sauvegarde et restauration</button>
        <button type="button" className="secondary" onClick={() => onNavigate('audit')}>Journal d’audit</button>
        <button type="button" className="secondary" onClick={() => onNavigate('agent')}>Paramètres Atlas Agent</button>
      </div>
    </section>}
    <p className="database-health__note" role="status">{state.checked ? `Dernière vérification : ${state.checked}. ` : ''}Ces contrôles ne prouvent pas l’intégrité ou la récupération des sauvegardes.</p>
  </section>;
}
