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
  const [speechValues, setSpeechValues] = useState<Record<string, string>>({});
  const [speech, setSpeech] = useState<{ voices: Record<string, string>; frenchOk: boolean; models: Array<{ language: string; label: string; voices: readonly string[] }> } | null>(null);
  const [savedSpeech, setSavedSpeech] = useState<Record<string, string> | null>(null);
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
  useEffect(() => {
    let active = true;
    void api.getAgentSpeech().then(r => {
      if (!active) return;
      setSpeech({ voices: r.data.voices, frenchOk: r.data.french_available, models: r.data.models });
      setSavedSpeech(r.data.voices); setSpeechValues(r.data.voices);
    }).catch(() => { if (active) setSpeech(null); });
    return () => { active = false; };
  }, []);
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
  const saveVoices = async () => {
    if (!speech) return;
    setBusy(true); setMessage('');
    try {
      const result = await api.saveAgentSpeech(speechValues);
      setSavedSpeech(result.data);
      setMessage(result.audit_recorded ? 'Voix enregistrées.' : 'Voix enregistrées, mais le journal d’audit est indisponible.');
    } catch { setMessage('Enregistrement des voix impossible. Vérifiez la connexion et réessayez.'); }
    finally { setBusy(false); }
  };
  const changed = !!values && JSON.stringify(values) !== JSON.stringify(saved);
  const voicesChanged = !!speech && JSON.stringify(speechValues) !== JSON.stringify(savedSpeech);
  return <div className="ac-panel" data-settings-anchor="agent-models">
    <div className="ac-settings-panel-head"><div><h2>Modèles Agent et analyse de documents</h2><span className="ac-settings-panel-sub">Trois réglages indépendants pour Groq. Les prix et limites dépendent du modèle et de votre compte.</span></div></div>
    <p className="muted">Cette liste ne contient pas tous les modèles Groq : seuls les modèles compatibles avec chaque usage y figurent. La disponibilité est vérifiée à l’ouverture. Le bouton et la récupération après retrait testent jusqu’à deux nouveaux modèles avec des données fictives : ces tests consomment du quota Groq et peuvent être facturés. Un modèle absent peut être retiré ou inaccessible à ce compte.</p>
    {values && fields.map(field => <div key={field.id} style={{ margin: '12px 0' }}>
      <label htmlFor={`model-${field.id}`}>{field.label}</label>
      <Select id={`model-${field.id}`} value={values[field.id]} disabled={busy} onChange={e => setValues({ ...values, [field.id]: e.target.value })}>
        {models.filter(m => (m.available !== false || values[field.id] === m.id) && (field.id === 'agent' ? m.agent : m.vision)).map(m => <option key={m.id} value={m.id} disabled={m.available === false && values[field.id] !== m.id}>{m.id}{m.available === false ? ' — indisponible' : m.available === null ? ' — état inconnu' : ''}</option>)}
      </Select>
    </div>)}
    <p className="muted">Les modèles texte ne lisent pas les images dans Atlas Agent. Pour les pièces d’identité et factures, seul un modèle vision vérifié peut être choisi. Les tests ne garantissent pas la qualité de l’analyse. Le réglage d’effort de raisonnement est disponible avec Qwen 3.8 et GPT-OSS ; il est ignoré pour les autres modèles découverts. Un effort supérieur peut consommer plus de quota et prendre plus de temps.</p>
    <div style={{ marginTop: 20 }}>
      <h3 style={{ marginBottom: 4 }}>Lecture vocale des réponses Atlas Agent</h3>
      <p className="muted">Groq Orpheus lit les réponses à la demande, après chaque réponse terminée. L’audio est facturé au caractère (environ 22 $ par million de caractères en anglais, 40 $ en arabe saoudien) et chaque requête est limitée à 200 caractères. Le français utilise Piper dans un conteneur privé Cloudflare, sans secret supplémentaire. Un abonnement Workers payant et un conteneur déployé sont nécessaires. Aucune traduction ni voix du navigateur n’est utilisée. Une limite quotidienne protège le compte.</p>
      {speech?.models.map(model => <div key={model.language} style={{ margin: '12px 0' }}>
        <label htmlFor={`speech-${model.language}`}>{model.label}</label>
        <Select id={`speech-${model.language}`} value={speechValues[model.language] || speech.voices[model.language]} disabled={busy} onChange={e => setSpeechValues({ ...speechValues, [model.language]: e.target.value })}>
          {model.voices.map(voice => <option key={voice} value={voice}>{voice}</option>)}
        </Select>
      </div>)}
      {speech && !speech.frenchOk && <p className="muted" role="status">Français : le conteneur privé Piper est indisponible dans ce déploiement.</p>}
      {!speech && <p className="muted" role="status">Réglages de voix indisponibles. La lecture vocale reste désactivée tant que la liste n’est pas chargée.</p>}
      <button type="button" className="secondary" disabled={busy || !voicesChanged} onClick={() => void saveVoices()}>Enregistrer les voix</button>
    </div>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      <button type="button" className="secondary" disabled={busy} onClick={() => void refresh(true)}>{busy ? 'Vérification…' : 'Vérifier les modèles'}</button>
      <button type="button" className="primary" disabled={busy || !checked || !changed} onClick={() => void save()}>Enregistrer les modèles</button>
    </div>
    {checked && <small>Vérifié : {new Date(checked).toLocaleString()}</small>}
    {message && <p role="status" aria-live="polite">{message}</p>}
  </div>;
}
