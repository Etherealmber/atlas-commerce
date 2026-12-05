import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import Select from '../ui/Select';

type Selections = { agent: string; agent_vision: string; identity: string; invoice: string; description: string };
type Model = { id: string; agent: boolean; vision: boolean; available: boolean | null };
const fields = [
  { id: 'agent', label: 'Atlas Agent · conversation texte' },
  { id: 'agent_vision', label: 'Atlas Agent · images' },
  { id: 'description', label: 'Génération de descriptions produits' },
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
  const mounted = useRef(true);
  const playback = useRef<{ audio: HTMLAudioElement; url: string } | null>(null);
  const stopPlayback = () => { if (playback.current) { playback.current.audio.pause(); URL.revokeObjectURL(playback.current.url); playback.current = null; } };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; stopPlayback(); }; }, []);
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
  const testVoice = async (language: string) => {
    const text: Record<string, string> = { fr: 'Bonjour, voici un exemple de la voix d’Atlas Agent.', en: 'Hello, this is a sample of the Atlas Agent voice.', ar: 'مرحباً، هذا مثال على صوت مساعد أطلس.' };
    if (!speech || !text[language]) return;
    setBusy(true); setMessage(''); stopPlayback();
    try {
      const result = await api.agentSpeech({ text: text[language], language, voice: speechValues[language] || speech.voices[language] });
      if (!mounted.current) return;
      const bytes = Uint8Array.from(atob(result.data.audio), c => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: result.data.mime }));
      const audio = new Audio(url);
      if (language === 'fr') audio.playbackRate = 0.9;
      playback.current = { audio, url };
      audio.onended = () => stopPlayback();
      await audio.play();
      setMessage('Test vocal en cours.');
    } catch (err: any) {
      stopPlayback();
      const messages: Record<string, string> = { SPEECH_PROVIDER_AUTH: 'Le fournisseur refuse la clé ou l’accès au modèle.', SPEECH_PROVIDER_QUOTA: 'Quota du fournisseur vocal épuisé.', SPEECH_PROVIDER_REQUEST: 'Le fournisseur refuse cette voix ou cette demande.', SPEECH_RATE_LIMITED: 'Limite vocale atteinte. Réessayez plus tard.', SPEECH_AUDIO_INVALID: 'Le fournisseur a renvoyé un audio invalide.', SPEECH_PROVIDER_NETWORK: 'Le fournisseur vocal est inaccessible ou a dépassé le délai.', SPEECH_PROVIDER_RESPONSE: 'Réponse du fournisseur vocal invalide.' };
      if (mounted.current) setMessage(messages[err?.code] || 'Test vocal impossible. Vérifiez la configuration et réessayez.');
    } finally { if (mounted.current) setBusy(false); }
  };
  const changed = !!values && JSON.stringify(values) !== JSON.stringify(saved);
  const voicesChanged = !!speech && JSON.stringify(speechValues) !== JSON.stringify(savedSpeech);
  return <div className="ac-panel" data-settings-anchor="agent-models">
    <div className="ac-settings-panel-head"><div><h2>Modèles Agent et analyse de documents</h2><span className="ac-settings-panel-sub">Cinq réglages indépendants pour Groq. Les prix et limites dépendent du modèle et de votre compte.</span></div></div>
    <p className="muted">Cette liste ne contient pas tous les modèles Groq : seuls les modèles compatibles avec chaque usage y figurent. La disponibilité est vérifiée à l’ouverture. Le bouton et la récupération après retrait testent jusqu’à deux nouveaux modèles avec des données fictives : ces tests consomment du quota Groq et peuvent être facturés. Un modèle absent peut être retiré ou inaccessible à ce compte.</p>
    {values && fields.map(field => <div key={field.id} style={{ margin: '12px 0' }}>
      <label htmlFor={`model-${field.id}`}>{field.label}</label>
      <Select id={`model-${field.id}`} value={values[field.id]} disabled={busy} onChange={e => setValues({ ...values, [field.id]: e.target.value })}>
        {models.filter(m => (m.available !== false || values[field.id] === m.id) && (field.id === 'agent' || field.id === 'description' ? m.agent : m.vision)).map(m => <option key={m.id} value={m.id} disabled={m.available === false && values[field.id] !== m.id}>{m.id}{m.available === false ? ' — indisponible' : m.available === null ? ' — état inconnu' : ''}</option>)}
      </Select>
    </div>)}
    <p className="muted">Atlas utilise le modèle texte pour les messages sans image et le modèle images quand une image est jointe. Pour les images, pièces d’identité et factures, seul un modèle vision vérifié peut être choisi. Les tests ne garantissent pas la qualité de l’analyse. Le réglage d’effort de raisonnement est disponible avec Qwen 3.8 et GPT-OSS ; il est ignoré pour les autres modèles découverts. Un effort supérieur peut consommer plus de quota et prendre plus de temps.</p>
    <div style={{ marginTop: 20 }}>
      <h3 style={{ marginBottom: 4 }}>Lecture vocale des réponses Atlas Agent</h3>
      <p className="muted">Groq Orpheus lit les réponses à la demande, après chaque réponse terminée. L’audio est facturé au caractère (environ 22 $ par million de caractères en anglais, 40 $ en arabe saoudien) et chaque requête est limitée à 200 caractères. Le français utilise Speechify : le texte est envoyé à ce prestataire et une clé API configurée côté serveur est nécessaire. Aucune traduction ni voix du navigateur n’est utilisée. Une limite quotidienne protège le compte.</p>
      {speech?.models.map(model => <div key={model.language} className="agent-voice-setting">
        <label htmlFor={`speech-${model.language}`}>{model.label}</label>
        <div className="agent-voice-setting__controls"><Select id={`speech-${model.language}`} value={speechValues[model.language] || speech.voices[model.language]} disabled={busy} onChange={e => setSpeechValues({ ...speechValues, [model.language]: e.target.value })}>
          {model.voices.map(voice => <option key={voice} value={voice}>{voice}</option>)}
        </Select><button type="button" className="secondary" disabled={busy || (model.language === 'fr' && !speech.frenchOk)} onClick={() => void testVoice(model.language)}>Tester la voix</button></div>
      </div>)}
      <p className="muted">Chaque test envoie une courte phrase au fournisseur et consomme du quota. Il teste la voix sélectionnée, même avant son enregistrement.</p>
      {speech && !speech.frenchOk && <p className="muted" role="status">Français : la clé Speechify est absente dans ce déploiement.</p>}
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
