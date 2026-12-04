import { useCallback, useEffect, useRef, useState } from 'react';
import { getToken } from '../../auth';
import { getApiBase } from '../../config';
import { api } from '../../api';

type Knowledge = {
  isAdmin: boolean;
  memory: { id: number; username: string; scope: string; content: string; created_at: string }[];
  context: string;
  guardrails: { id: number; rule: string; active: number; created_at: string }[];
  guardrailsTruncated: boolean;
  docs: { id: number; name: string; chars: number; created_at: string }[];
  tools: { name: string; description: string; enabled: boolean; allowedForRole: boolean }[];
};

const cardTitle: React.CSSProperties = { fontSize: 15, marginTop: 0, marginBottom: 8 };
const hint: React.CSSProperties = { fontSize: 12, color: 'var(--muted)', lineHeight: 1.5, margin: '0 0 10px' };
const row: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '7px 10px',
  border: '1px solid var(--line)',
  borderRadius: 10,
  marginBottom: 6,
  fontSize: 13,
};
const input: React.CSSProperties = { flex: '1 1 auto', minWidth: 0 };

/**
 * v0.7.7 — Paramètres → Intégrations : pilote MÉMOIRE, CONTEXTE, GARDE-FOUS,
 * OUTILS et BASE DE CONNAISSANCES (RAG) de l'Atlas Agent. Tout est persisté
 * côté serveur (D1) et injecté dans chaque conversation de l'Agent.
 */
export default function AgentKnowledgePanel() {
  const [k, setK] = useState<Knowledge | null>(null);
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
    try {
      const r = await api.getAgentKnowledge();
      if (!current()) return;
      const d = (r as any)?.data;
      setK(d ? {
        isAdmin: !!d.isAdmin,
        context: String(d.context ?? ''),
        memory: Array.isArray(d.memory) ? d.memory : [],
        guardrails: Array.isArray(d.guardrails) ? d.guardrails : [],
        guardrailsTruncated: d.guardrailsTruncated === true,
        docs: Array.isArray(d.docs) ? d.docs : [],
        tools: Array.isArray(d.tools) ? d.tools : [],
      } : null);
      setCtx((prev) => prev ?? (r as any)?.data?.context ?? '');
    } catch {
      if (current()) { setK(null); setCtx(null); setErr('Impossible de charger le savoir de l’Agent.'); }
    }
  }, []);

  useEffect(() => {
    const reset = () => {
      sessionGeneration.current++; loadGeneration.current++;
      setK(null); setCtx(null); setErr(''); setMem(''); setRule(''); setDocName(''); setDocBody(''); setBusy(false);
      void reload();
    };
    reset();
    window.addEventListener('storage', reset);
    window.addEventListener('atlas-profile-changed', reset);
    return () => { sessionGeneration.current++; loadGeneration.current++; window.removeEventListener('storage', reset); window.removeEventListener('atlas-profile-changed', reset); };
  }, [reload]);

  const run = async (fn: () => Promise<unknown>, okMsg?: string) => {
    const generation = sessionGeneration.current, token = getToken(), base = getApiBase();
    const current = () => generation === sessionGeneration.current && token === getToken() && base === getApiBase();
    setBusy(true);
    setErr('');
    try {
      await fn();
      if (!current()) return;
      await reload();
      if (current() && okMsg) setErr('');
    } catch (e: any) {
      if (current()) setErr(String(e?.message || 'Action refusée.'));
    } finally {
      if (current()) setBusy(false);
    }
  };

  if (!k) {
    return (
      <div className="card" style={{ marginBottom: 16, padding: 16 }} data-settings-anchor="agent-knowledge">
        <h2 style={cardTitle}>Mémoire & savoir de l’Agent</h2>
        <p style={hint}>{err || 'Chargement…'}</p>
      </div>
    );
  }

  return (
    <div className="card" style={{ marginBottom: 16, padding: 16 }} data-settings-anchor="agent-knowledge">
      <h2 style={cardTitle}>Mémoire & savoir de l’Atlas Agent</h2>
      <p style={hint}>
        Mémoire, contexte métier, garde-fous, outils et base de connaissances (RAG) : tout ce que l’Agent
        utilise à chaque conversation, éditable ici. La mémoire personnelle est privée à votre compte.
      </p>
      {err && (
        <p style={{ fontSize: 12, color: '#b91c1c', marginBottom: 10 }} role="alert">
          {err}
        </p>
      )}

      {/* ── Mémoire ── */}
      <h3 style={{ fontSize: 13, margin: '14px 0 8px' }}>Mémoire</h3>
      {k.memory.length === 0 && <p style={hint}>Aucun souvenir enregistré pour l’instant.</p>}
      {k.memory.map((m) => (
        <div key={m.id} style={row}>
          <span
            style={{
              fontSize: 10,
              fontWeight: 800,
              textTransform: 'uppercase',
              padding: '2px 7px',
              borderRadius: 999,
              border: '1px solid var(--line)',
              flex: '0 0 auto',
            }}
          >
            {m.scope === 'org' ? 'Org' : 'Moi'}
          </span>
          <span style={{ flex: '1 1 auto', minWidth: 0 }}>{m.content}</span>
          {(k.isAdmin || m.scope === 'user') && (
            <button
              type="button"
              className="secondary"
              style={{ flex: '0 0 auto', padding: '3px 9px', fontSize: 12 }}
              disabled={busy}
              aria-label={`Supprimer le souvenir ${m.content}`}
              onClick={() => void run(() => api.deleteAgentMemory(m.id))}
            >
              Retirer
            </button>
          )}
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <input
          style={input}
          value={mem}
          maxLength={500}
          placeholder="Ex. : le client préfère les factures par WhatsApp…"
          onChange={(e) => setMem(e.target.value)}
          aria-label="Nouveau souvenir"
        />
        <button
          type="button"
          className="primary"
          disabled={busy || !mem.trim()}
          onClick={() => {
            const v = mem.trim();
            setMem('');
            void run(() => api.addAgentMemory(v, 'user'));
          }}
        >
          Mémoriser
        </button>
      </div>

      {/* ── Contexte (org) ── */}
      {k.isAdmin && (
        <>
          <h3 style={{ fontSize: 13, margin: '18px 0 8px' }}>Contexte métier</h3>
          <p style={hint}>Injecté à chaque conversation (ton, horaires, règles commerciales…).</p>
          <textarea
            style={{ width: '100%', minHeight: 84, fontSize: 13 }}
            value={ctx ?? k.context}
            maxLength={4000}
            onChange={(e) => setCtx(e.target.value)}
            aria-label="Contexte métier"
          />
          <button
            type="button"
            className="secondary"
            style={{ marginTop: 8 }}
            disabled={busy}
            onClick={() => void run(() => api.setAgentContext(ctx ?? ''), 'ok')}
          >
            Enregistrer le contexte
          </button>
        </>
      )}

      {/* ── Garde-fous (org) ── */}
      {k.isAdmin && (
        <>
          <h3 style={{ fontSize: 13, margin: '18px 0 8px' }}>Garde-fous</h3>
          <p style={hint}>Règles absolues imposées à l’Agent (prioritaires sur tout le reste).</p>
          {k.guardrailsTruncated && <p role="status">Seules les 200 premières règles sont affichées, actives en premier. Supprimez ou désactivez des règles pour afficher les suivantes.</p>}
          {k.guardrails.filter(g => g.active === 1).length > 40 && <p role="alert">L’Agent ne peut pas discuter avec plus de 40 règles actives. Désactivez ou supprimez les règles en trop.</p>}
          {k.guardrails.map((g) => (
            <div key={g.id} style={row}>
              <input
                type="checkbox"
                checked={g.active === 1}
                aria-label={`Activer la règle ${g.rule}`}
                onChange={(e) => void run(() => api.setAgentGuardrailActive(g.id, e.target.checked))}
              />
              <span style={{ flex: '1 1 auto', minWidth: 0, opacity: g.active === 1 ? 1 : 0.55 }}>{g.rule}</span>
              <button
                type="button"
                className="secondary"
                style={{ flex: '0 0 auto', padding: '3px 9px', fontSize: 12 }}
                disabled={busy}
                aria-label={`Supprimer la règle ${g.rule}`}
                onClick={() => void run(() => api.deleteAgentGuardrail(g.id))}
              >
                Supprimer
              </button>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <input
              style={input}
              value={rule}
              maxLength={300}
              placeholder="Ex. : ne jamais modifier un prix sans confirmation écrite"
              onChange={(e) => setRule(e.target.value)}
              aria-label="Nouvelle règle"
            />
            <button
              type="button"
              className="primary"
              disabled={busy || !rule.trim()}
              onClick={() => {
                const v = rule.trim();
                setRule('');
                void run(() => api.addAgentGuardrail(v));
              }}
            >
              Ajouter
            </button>
          </div>
        </>
      )}

      {/* ── Base de connaissances RAG (org) ── */}
      {k.isAdmin && (
        <>
          <h3 style={{ fontSize: 13, margin: '18px 0 8px' }}>Base de connaissances (RAG)</h3>
          <p style={hint}>
            Documents texte interrogés par recherche à chaque question (procédures, tarifs, catalogue…).
          </p>
          {k.docs.map((d) => (
            <div key={d.id} style={row}>
              <span style={{ flex: '1 1 auto', minWidth: 0 }}>
                <strong style={{ fontSize: 12.5 }}>{d.name}</strong>
                <span style={{ display: 'block', fontSize: 11.5, color: 'var(--muted)' }}>
                  {d.chars.toLocaleString('fr-FR')} caractères
                </span>
              </span>
              <button
                type="button"
                className="secondary"
                style={{ flex: '0 0 auto', padding: '3px 9px', fontSize: 12 }}
                disabled={busy}
                aria-label={`Supprimer le document ${d.name}`}
                onClick={() => void run(() => api.deleteAgentDoc(d.id))}
              >
                Supprimer
              </button>
            </div>
          ))}
          <input
            style={{ ...input, marginBottom: 6 }}
            value={docName}
            maxLength={120}
            placeholder="Nom du document (ex. : Procédure retour marchandises)"
            onChange={(e) => setDocName(e.target.value)}
            aria-label="Nom du document"
          />
          <textarea
            style={{ width: '100%', minHeight: 90, fontSize: 13 }}
            value={docBody}
            maxLength={20000}
            placeholder="Collez ici le contenu texte du document…"
            onChange={(e) => setDocBody(e.target.value)}
            aria-label="Contenu du document"
          />
          <button
            type="button"
            className="secondary"
            style={{ marginTop: 8 }}
            disabled={busy || !docBody.trim()}
            onClick={() => {
              const n = docName.trim() || 'Document';
              const b = docBody.trim();
              setDocName('');
              setDocBody('');
              void run(() => api.addAgentDoc(n, b));
            }}
          >
            Indexer le document
          </button>
        </>
      )}
    </div>
  );
}
