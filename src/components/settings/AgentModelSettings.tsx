import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import Select from '../ui/Select';

type Selections = { agent: string; identity: string; invoice: string };
type Model = { id: string; agent: boolean; vision: boolean; available: boolean | null };
const fields = [
  { id: 'agent', label: 'Atlas Agent' },
  { id: 'identity', label: 'Analyse des pièces d’identité' },
  { id: 'invoice', label: 'Analyse des factures d’achat' },
] as const;

export default function AgentModelSettings() {
  const [values, setValues] = useState<Selections | null>(null);
  const [saved, setSaved] = useState<Selections | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [checked, setChecked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const refresh = useCallback(async (keepChanges = false) => {
    setBusy(true); setMessage('');
    try {
      const { data } = await (keepChanges ? api.refreshAgentModels() : api.getAgentModels());
      setSaved(data.selections); setValues(data.selections);
      setModels(data.models); setChecked(data.checked_at);
      if (!data.checked_at) setMessage('Vérification Groq indisponible. Les modèles ne peuvent pas être enregistrés avant une vérification réussie.');
    } catch { setMessage('Paramètres des modèles indisponibles. Réessayez.'); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const save = async () => {
    if (!values) return;
    setBusy(true); setMessage('');
    try {
      const result = await api.saveAgentModels(values);
      setSaved(result.data);
      setMessage(result.audit_recorded ? 'Modèles enregistrés.' : 'Modèles enregistrés, mais le journal d’audit est indisponible.');
      await refresh();
      setMessage(result.audit_recorded ? 'Modèles enregistrés.' : 'Modèles enregistrés, mais le journal d’audit est indisponible.');
    } catch (err: any) { setMessage(err?.code === 'MODEL_NOT_AVAILABLE' ? 'Un modèle choisi n’est plus disponible. Vérifiez la liste.' : 'Enregistrement impossible. Vérifiez la connexion et réessayez.'); }
    finally { setBusy(false); }
  };
  const changed = !!values && JSON.stringify(values) !== JSON.stringify(saved);
  return <div className="ac-panel" data-settings-anchor="agent-models">
    <div className="ac-settings-panel-head"><div><h2>Modèles Agent et analyse de documents</h2><span className="ac-settings-panel-sub">Trois réglages indépendants pour Groq. Les prix et limites dépendent du modèle et de votre compte.</span></div></div>
    <p className="muted">La liste est vérifiée à l’ouverture. Le bouton et la récupération après retrait testent jusqu’à deux nouveaux modèles avec des données fictives : ces tests consomment du quota Groq et peuvent être facturés. Un modèle absent peut être retiré ou inaccessible à ce compte.</p>
    {values && fields.map(field => <div key={field.id} style={{ margin: '12px 0' }}>
      <label htmlFor={`model-${field.id}`}>{field.label}</label>
      <Select id={`model-${field.id}`} value={values[field.id]} disabled={busy} onChange={e => setValues({ ...values, [field.id]: e.target.value })}>
        {models.filter(m => (m.available !== false || values[field.id] === m.id) && (field.id === 'agent' ? m.agent : m.vision)).map(m => <option key={m.id} value={m.id} disabled={m.available === false && values[field.id] !== m.id}>{m.id}{m.available === false ? ' — indisponible' : m.available === null ? ' — état inconnu' : ''}</option>)}
      </Select>
    </div>)}
    <p className="muted">Les modèles texte ne lisent pas les images dans Atlas Agent. Pour les pièces d’identité et factures, seul un modèle vision vérifié peut être choisi. Les tests ne garantissent pas la qualité de l’analyse.</p>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      <button type="button" className="secondary" disabled={busy} onClick={() => void refresh(true)}>{busy ? 'Vérification…' : 'Vérifier les modèles'}</button>
      <button type="button" className="primary" disabled={busy || !checked || !changed} onClick={() => void save()}>Enregistrer les modèles</button>
    </div>
    {checked && <small>Vérifié : {new Date(checked).toLocaleString()}</small>}
    {message && <p role="status" aria-live="polite">{message}</p>}
  </div>;
}
