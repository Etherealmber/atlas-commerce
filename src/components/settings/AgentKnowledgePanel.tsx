import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Brain, Building2, FileText, Plus, Save, ShieldAlert, Trash2, Wrench } from 'lucide-react';
import { getToken } from '../../auth';
import { getApiBase } from '../../config';
import { api } from '../../api';
import './agent-settings.css';

type Knowledge = {
  isAdmin: boolean;
  memory: { id: number; username: string; scope: string; content: string; created_at: string }[];
  context: string;
  guardrails: { id: number; rule: string; active: number; created_at: string }[];
  guardrailsTruncated: boolean;
  docs: { id: number; name: string; chars: number; created_at: string }[];
  tools: { name: string; description: string; enabled: boolean; allowedForRole: boolean }[];
};

const INITIAL_SECTIONS = ['Mémoire', 'Outils disponibles', 'Contexte métier', 'Garde-fous', 'Base de connaissances'];

/**
 * v0.7.7 — Paramètres → Atlas Agent : mémoire, contexte, garde-fous,
 * outils et base de connaissances (RAG). Les données restent côté serveur.
 */
export default function AgentKnowledgePanel() {
  const [k, setK] = useState<Knowledge | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [mem, setMem] = useState('');
  const [ctx, setCtx] = useState<string | null>(null);
  const [rule, setRule] = useState('');
  const [docName, setDocName] = useState('');
  const [docBody, setDocBody] = useState('');
  const [busy, setBusy] = useState(false);
  const loadGeneration = useRef(0);
  const sessionGeneration = useRef(0);

  const reload = useCallback(async () => {
    const generation = ++loadGeneration.current;
    const token = getToken(), base = getApiBase();
    const current = () => generation === loadGeneration.current && token === getToken() && base === getApiBase();
    setLoading(true);
    try {
      const r = await api.getAgentKnowledge();
      if (!current()) return;
      const d = (r as any)?.data;
      if (!d || typeof d !== 'object' || Array.isArray(d) ||
          typeof d.isAdmin !== 'boolean' || typeof d.context !== 'string' ||
          !Array.isArray(d.memory) || !Array.isArray(d.guardrails) ||
          typeof d.guardrailsTruncated !== 'boolean' || !Array.isArray(d.docs) || !Array.isArray(d.tools)) {
        throw new Error('knowledge_unavailable');
      }
      setK({
        isAdmin: d.isAdmin,
        context: d.context,
        memory: d.memory,
        guardrails: d.guardrails,
        guardrailsTruncated: d.guardrailsTruncated,
        docs: d.docs,
        tools: d.tools,
      });
      setCtx((prev) => prev ?? d.context);
      setErr('');
    } catch {
      if (current()) setErr('Impossible de charger le savoir de l’Agent. Les collections restent inconnues.');
    } finally {
      if (current()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const reset = () => {
      sessionGeneration.current++; loadGeneration.current++;
      setK(null); setCtx(null); setErr(''); setLoading(true);
      setMem(''); setRule(''); setDocName(''); setDocBody(''); setBusy(false);
      void reload();
    };
    reset();
    window.addEventListener('storage', reset);
    window.addEventListener('atlas-profile-changed', reset);
    return () => {
      sessionGeneration.current++; loadGeneration.current++;
      window.removeEventListener('storage', reset);
      window.removeEventListener('atlas-profile-changed', reset);
    };
  }, [reload]);

  const run = async (fn: () => Promise<unknown>) => {
    const generation = sessionGeneration.current, token = getToken(), base = getApiBase();
    const current = () => generation === sessionGeneration.current && token === getToken() && base === getApiBase();
    setBusy(true);
    setErr('');
    try {
      await fn();
      if (!current()) return;
      await reload();
    } catch (e: any) {
      if (current()) setErr(String(e?.message || 'Action refusée.'));
    } finally {
      if (current()) setBusy(false);
    }
  };

  const countLabel = (count: number, singular: string, plural = `${singular}s`) => `${count} ${count === 1 ? singular : plural}`;

  return (
    <section className="agent-knowledge card" data-settings-anchor="agent-knowledge" aria-labelledby="agent-knowledge-title" aria-busy={loading && !k}>
      <header className="agent-settings__header">
        <div className="agent-settings__title-group">
          <span className="agent-settings__icon agent-settings__icon--knowledge"><BookOpen size={19} aria-hidden="true" /></span>
          <div>
            <p className="agent-settings__eyebrow">ATLAS AGENT · PERSONNALISATION</p>
            <h2 id="agent-knowledge-title">Mémoire &amp; savoir de l’Atlas Agent</h2>
            <p>Gérez ce que l’Agent peut retenir, le contexte métier, ses règles et les documents de référence.</p>
          </div>
        </div>
        {k && <span className="agent-settings__live-badge">{loading ? 'Actualisation…' : 'Données chargées'}</span>}
      </header>

      {err && <p className="agent-settings__error" role="alert">{err}</p>}

      {!k && loading && (
        <div className="agent-knowledge__loading" role="status" aria-live="polite">
          <span className="agent-settings__loading-label">Chargement des données de l’Agent…</span>
          <div className="agent-knowledge__loading-grid">
            {INITIAL_SECTIONS.map(section => (
              <div className="agent-knowledge__loading-card" key={section}>
                <strong>{section}</strong>
                <span className="agent-settings__skeleton agent-settings__skeleton--line" />
                <span className="agent-settings__skeleton agent-settings__skeleton--short" />
              </div>
            ))}
          </div>
        </div>
      )}

      {!k && !loading && (
        <div className="agent-settings__load-error" role="status">
          <p>Les éléments de mémoire, règles et documents n’ont pas été chargés. Aucun état vide n’est supposé.</p>
          <button type="button" className="secondary" disabled={loading} onClick={() => void reload()}>Réessayer</button>
        </div>
      )}

      {k && (
        <>
          <p className="agent-settings__privacy-note"><ShieldAlert size={15} aria-hidden="true" /> La mémoire personnelle est privée à votre compte. Les modifications sont enregistrées côté serveur.</p>

          <div className="agent-knowledge__grid">
            <section className="agent-settings__section agent-knowledge__memory" aria-labelledby="agent-memory-title">
              <div className="agent-settings__section-head">
                <div><span className="agent-settings__section-icon"><Brain size={17} aria-hidden="true" /></span><h3 id="agent-memory-title">Mémoire</h3></div>
                <span className="agent-settings__count">{countLabel(k.memory.length, 'souvenir')}</span>
              </div>
              <p className="agent-settings__hint">Souvenirs utilisés pour personnaliser les conversations de l’Agent.</p>
              {k.memory.length === 0 ? (
                <p className="agent-settings__empty">Aucun souvenir enregistré pour l’instant.</p>
              ) : (
                <div className="agent-knowledge__list">
                  {k.memory.map(m => (
                    <article key={m.id} className="agent-knowledge__item">
                      <span className="agent-knowledge__scope">{m.scope === 'org' ? 'Organisation' : 'Personnel'}</span>
                      <p>{m.content}</p>
                      {(k.isAdmin || m.scope === 'user') && <button type="button" className="secondary agent-settings__icon-button" disabled={busy} aria-label={`Supprimer le souvenir ${m.content}`} onClick={() => void run(() => api.deleteAgentMemory(m.id))}><Trash2 size={14} />Retirer</button>}
                    </article>
                  ))}
                </div>
              )}
              <form className="agent-settings__form" onSubmit={event => { event.preventDefault(); const value = mem.trim(); if (!value) return; setMem(''); void run(() => api.addAgentMemory(value, 'user')); }}>
                <input value={mem} maxLength={500} placeholder="Ex. : le client préfère les factures par WhatsApp…" onChange={event => setMem(event.target.value)} aria-label="Nouveau souvenir" />
                <button type="submit" className="primary" disabled={busy || !mem.trim()}><Plus size={15} />Mémoriser</button>
              </form>
            </section>

            <section className="agent-settings__section agent-knowledge__tools" aria-labelledby="agent-tools-title">
              <div className="agent-settings__section-head">
                <div><span className="agent-settings__section-icon"><Wrench size={17} aria-hidden="true" /></span><h3 id="agent-tools-title">Outils disponibles</h3></div>
                <span className="agent-settings__count">{countLabel(k.tools.length, 'outil')}</span>
              </div>
              <p className="agent-settings__hint">Aperçu des capacités attribuées à votre rôle. Les permissions se règlent dans le panneau dédié.</p>
              {k.tools.length === 0 ? <p className="agent-settings__empty">Aucun outil déclaré pour ce compte.</p> : (
                <div className="agent-knowledge__list">
                  {k.tools.map(tool => (
                    <article className="agent-knowledge__tool" key={tool.name}>
                      <span className={`agent-knowledge__tool-state${tool.enabled && tool.allowedForRole ? ' is-enabled' : ''}`} aria-label={tool.enabled && tool.allowedForRole ? 'Outil disponible' : 'Outil non disponible'} />
                      <div><strong>{tool.name}</strong><p>{tool.description}</p></div>
                      <span className={`agent-knowledge__tool-label${tool.enabled && tool.allowedForRole ? ' is-enabled' : ''}`}>{tool.enabled && tool.allowedForRole ? 'Disponible' : 'Désactivé'}</span>
                    </article>
                  ))}
                </div>
              )}
            </section>

            {k.isAdmin && (
              <section className="agent-settings__section agent-knowledge__context" aria-labelledby="agent-context-title">
                <div className="agent-settings__section-head">
                  <div><span className="agent-settings__section-icon"><Building2 size={17} aria-hidden="true" /></span><h3 id="agent-context-title">Contexte métier</h3></div>
                  <span className="agent-settings__section-meta">Administrateurs</span>
                </div>
                <p className="agent-settings__hint">Injecté à chaque conversation : ton, horaires, règles commerciales et informations utiles.</p>
                <textarea value={ctx ?? k.context} maxLength={4000} onChange={event => setCtx(event.target.value)} aria-label="Contexte métier" placeholder="Décrivez le contexte de l’entreprise…" />
                <div className="agent-settings__section-actions"><small>{(ctx ?? k.context).length.toLocaleString('fr-FR')} / 4 000 caractères</small><button type="button" className="secondary" disabled={busy} onClick={() => void run(() => api.setAgentContext(ctx ?? ''))}><Save size={15} />Enregistrer le contexte</button></div>
              </section>
            )}

            {k.isAdmin && (
              <section className="agent-settings__section agent-knowledge__guardrails" aria-labelledby="agent-guardrails-title">
                <div className="agent-settings__section-head">
                  <div><span className="agent-settings__section-icon"><ShieldAlert size={17} aria-hidden="true" /></span><h3 id="agent-guardrails-title">Garde-fous</h3></div>
                  <span className="agent-settings__count">{countLabel(k.guardrails.length, 'règle')}</span>
                </div>
                <p className="agent-settings__hint">Règles de sécurité prioritaires. Les règles actives sont plafonnées à 40.</p>
                {k.guardrailsTruncated && <p className="agent-settings__notice" role="status">Seules les 200 premières règles sont affichées, actives en premier. Supprimez ou désactivez des règles pour afficher les suivantes.</p>}
                {k.guardrails.filter(g => g.active === 1).length > 40 && <p className="agent-settings__error" role="alert">L’Agent ne peut pas discuter avec plus de 40 règles actives. Désactivez ou supprimez les règles en trop.</p>}
                {k.guardrails.length === 0 ? <p className="agent-settings__empty">Aucune règle configurée.</p> : (
                  <div className="agent-knowledge__list">
                    {k.guardrails.map(g => (
                      <article key={g.id} className={`agent-knowledge__item agent-knowledge__item--rule${g.active !== 1 ? ' is-inactive' : ''}`}>
                        <label className="agent-knowledge__rule-toggle"><input type="checkbox" checked={g.active === 1} aria-label={`Activer la règle ${g.rule}`} disabled={busy} onChange={event => void run(() => api.setAgentGuardrailActive(g.id, event.target.checked))} /><span>{g.active === 1 ? 'Active' : 'Inactive'}</span></label>
                        <p>{g.rule}</p>
                        <button type="button" className="secondary agent-settings__icon-button" disabled={busy} aria-label={`Supprimer la règle ${g.rule}`} onClick={() => void run(() => api.deleteAgentGuardrail(g.id))}><Trash2 size={14} />Supprimer</button>
                      </article>
                    ))}
                  </div>
                )}
                <form className="agent-settings__form" onSubmit={event => { event.preventDefault(); const value = rule.trim(); if (!value) return; setRule(''); void run(() => api.addAgentGuardrail(value)); }}>
                  <input value={rule} maxLength={300} placeholder="Ex. : ne jamais modifier un prix sans confirmation écrite" onChange={event => setRule(event.target.value)} aria-label="Nouvelle règle" />
                  <button type="submit" className="primary" disabled={busy || !rule.trim()}><Plus size={15} />Ajouter une règle</button>
                </form>
              </section>
            )}

            {k.isAdmin && (
              <section className="agent-settings__section agent-knowledge__docs" aria-labelledby="agent-docs-title">
                <div className="agent-settings__section-head">
                  <div><span className="agent-settings__section-icon"><FileText size={17} aria-hidden="true" /></span><h3 id="agent-docs-title">Base de connaissances (RAG)</h3></div>
                  <span className="agent-settings__count">{countLabel(k.docs.length, 'document')}</span>
                </div>
                <p className="agent-settings__hint">Documents texte consultés par recherche à chaque question : procédures, tarifs, catalogue et références internes.</p>
                {k.docs.length === 0 ? <p className="agent-settings__empty">Aucun document indexé.</p> : (
                  <div className="agent-knowledge__list">
                    {k.docs.map(d => (
                      <article className="agent-knowledge__doc" key={d.id}>
                        <span className="agent-knowledge__doc-icon"><FileText size={16} aria-hidden="true" /></span>
                        <div><strong>{d.name}</strong><small>{d.chars.toLocaleString('fr-FR')} caractères</small></div>
                        <button type="button" className="secondary agent-settings__icon-button" disabled={busy} aria-label={`Supprimer le document ${d.name}`} onClick={() => void run(() => api.deleteAgentDoc(d.id))}><Trash2 size={14} />Supprimer</button>
                      </article>
                    ))}
                  </div>
                )}
                <div className="agent-knowledge__document-form">
                  <label>Ajouter un document
                    <input value={docName} maxLength={120} placeholder="Nom du document (ex. : Procédure retour marchandises)" onChange={event => setDocName(event.target.value)} aria-label="Nom du document" />
                  </label>
                  <label>Contenu texte
                    <textarea value={docBody} maxLength={20000} placeholder="Collez ici le contenu texte du document…" onChange={event => setDocBody(event.target.value)} aria-label="Contenu du document" />
                  </label>
                  <div className="agent-settings__section-actions"><small>{docBody.length.toLocaleString('fr-FR')} / 20 000 caractères</small><button type="button" className="secondary" disabled={busy || !docBody.trim()} onClick={() => { const name = docName.trim() || 'Document'; const body = docBody.trim(); setDocName(''); setDocBody(''); void run(() => api.addAgentDoc(name, body)); }}><Plus size={15} />Indexer le document</button></div>
                </div>
              </section>
            )}
          </div>
          {err && <p className="agent-settings__error" role="alert">{err}</p>}
          {loading && <p className="agent-settings__refresh-note" role="status">Actualisation des informations… Les valeurs affichées sont le dernier état chargé.</p>}
        </>
      )}
    </section>
  );
}
