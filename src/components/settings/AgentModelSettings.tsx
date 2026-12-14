import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Info, RefreshCw, Save, Volume2 } from 'lucide-react';
import { api } from '../../api';
import Select from '../ui/Select';
import './agent-model-settings.css';

type Selections = { agent: string; agent_vision: string; identity: string; invoice: string; description: string };
type Model = { id: string; agent: boolean; vision: boolean; available: boolean | null };
const fields = [
  { id: 'agent', label: 'Conversation texte', help: 'Réponses Atlas Agent sans image jointe.', modelGroup: 'agent' },
  { id: 'agent_vision', label: 'Images dans Atlas Agent', help: 'Compréhension visuelle des images jointes à une conversation.', modelGroup: 'vision' },
  { id: 'description', label: 'Descriptions produits', help: 'Rédaction de descriptions commerciales à partir des informations saisies.', modelGroup: 'agent' },
  { id: 'identity', label: 'Pièces d’identité', help: 'Lecture assistée des documents d’identité. Vérifiez toujours les résultats.', modelGroup: 'vision' },
  { id: 'invoice', label: 'Factures d’achat', help: 'Extraction des informations de facture. Vérifiez les montants et les dates.', modelGroup: 'vision' },
] as const;

function checkedLabel(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : null;
}

export default function AgentModelSettings() {
  const [values, setValues] = useState<Selections | null>(null);
  const [saved, setSaved] = useState<Selections | null>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [checked, setChecked] = useState<string | null>(null);
  const [speechValues, setSpeechValues] = useState<Record<string, string>>({});
  const [speech, setSpeech] = useState<{ voices: Record<string, string>; frenchOk: boolean; models: Array<{ language: string; label: string; voices: readonly string[] }> } | null>(null);
  const [speechStatus, setSpeechStatus] = useState<'loading' | 'ready' | 'error'>('loading');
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
      setSavedSpeech(r.data.voices); setSpeechValues(r.data.voices); setSpeechStatus('ready');
    }).catch(() => { if (active) { setSpeech(null); setSpeechStatus('error'); } });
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
  const checkedAtLabel = checkedLabel(checked);

  return <div className="ac-panel agent-model-settings" data-settings-anchor="agent-models" aria-busy={busy}>
    <div className="ac-settings-panel-head agent-model-settings__header">
      <div>
        <span className="agent-model-settings__eyebrow">CONFIGURATION IA</span>
        <h2>Modèles Agent et analyse de documents</h2>
        <span className="ac-settings-panel-sub">Choisissez un modèle adapté à chaque tâche. Les prix et les limites dépendent du fournisseur et de votre compte.</span>
      </div>
      {checkedAtLabel && <span className="agent-model-settings__checked"><CheckCircle2 size={15} aria-hidden="true" /> Vérifié · {checkedAtLabel}</span>}
    </div>

    <div className="agent-model-settings__notice" role="note">
      <Info size={17} aria-hidden="true" />
      <p>La liste affiche seulement les modèles compatibles avec chaque usage, pas tout le catalogue Groq. La disponibilité est vérifiée à l’ouverture. Vérifier ou récupérer des modèles peut tester jusqu’à deux nouveaux modèles avec des données fictives, consommer du quota et entraîner des frais. Un modèle absent peut avoir été retiré ou être inaccessible à ce compte.</p>
    </div>

    <section className="agent-model-settings__section" aria-labelledby="agent-models-title">
      <div className="agent-model-settings__section-heading">
        <span className="agent-model-settings__section-icon" aria-hidden="true">01</span>
        <div><h3 id="agent-models-title">Modèles par usage</h3><p>Cinq réglages indépendants · fournisseur Groq</p></div>
      </div>
      {values ? <div className="agent-model-settings__grid">
        {fields.map(field => <div className="agent-model-settings__field" key={field.id}>
          <div className="agent-model-settings__field-copy">
            <label htmlFor={`model-${field.id}`}>{field.label}</label>
            <p id={`model-${field.id}-help`}>{field.help}</p>
          </div>
          <Select
            id={`model-${field.id}`}
            className="agent-model-settings__select"
            aria-describedby={`model-${field.id}-help`}
            value={values[field.id]}
            disabled={busy}
            onChange={e => setValues({ ...values, [field.id]: e.target.value })}
          >
            {models.filter(m => (m.available !== false || values[field.id] === m.id) && (field.modelGroup === 'agent' ? m.agent : m.vision)).map(m => <option key={m.id} value={m.id} disabled={m.available === false && values[field.id] !== m.id}>{m.id}{m.available === false ? ' — indisponible' : m.available === null ? ' — état inconnu' : ''}</option>)}
          </Select>
        </div>)}
      </div> : <div className="agent-model-settings__loading" role="status"><span className="agent-settings__skeleton" /><span className="agent-settings__skeleton" /><span className="agent-settings__skeleton" /><span className="agent-model-settings__loading-label">{busy ? 'Chargement des modèles…' : 'Liste des modèles indisponible.'}</span></div>}

      <p className="agent-model-settings__footnote">Atlas utilise le modèle texte quand aucun fichier image n’est joint et le modèle vision lorsqu’une image est envoyée. Pour les pièces d’identité et les factures, seul un modèle vision vérifié peut être choisi. Le réglage d’effort de raisonnement est pris en charge par Qwen 3.8 et GPT-OSS seulement ; un effort supérieur peut augmenter le coût et le temps de réponse.</p>
      <div className="agent-model-settings__actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => void refresh(true)}>
          <RefreshCw size={15} aria-hidden="true" /> {busy ? 'Vérification…' : 'Vérifier les modèles'}
        </button>
        <button type="button" className="primary" disabled={busy || !checked || !changed} onClick={() => void save()}>
          <Save size={15} aria-hidden="true" /> Enregistrer les modèles
        </button>
      </div>
    </section>

    <section className="agent-model-settings__section agent-model-settings__voice" aria-labelledby="agent-voice-title">
      <div className="agent-model-settings__section-heading">
        <span className="agent-model-settings__section-icon" aria-hidden="true"><Volume2 size={17} /></span>
        <div><h3 id="agent-voice-title">Lecture vocale des réponses</h3><p>Voix à la demande · après la réponse complète</p></div>
      </div>
      <p className="agent-model-settings__voice-intro">Groq Orpheus est utilisé pour l’anglais et l’arabe saoudien ; le français utilise Speechify et nécessite une clé configurée côté serveur. Le texte est envoyé au fournisseur vocal. Aucune traduction ni voix du navigateur n’est utilisée. Chaque test envoie une courte phrase et consomme du quota. Groq limite chaque requête à 200 caractères ; pour le français, Speechify reçoit au plus un bloc de 1 200 caractères. Un quota quotidien protège le compte.</p>
      <div className="agent-model-settings__voices">
        {speech?.models.map(model => <div key={model.language} className="agent-model-settings__voice-row">
          <div className="agent-model-settings__voice-copy">
            <label htmlFor={`speech-${model.language}`}>{model.label}</label>
            <span>{model.language === 'fr' ? speech.frenchOk ? 'Speechify · configuration disponible' : 'Speechify · clé serveur manquante' : 'Groq Orpheus · à la demande'}</span>
          </div>
          <div className="agent-model-settings__voice-controls">
            <Select id={`speech-${model.language}`} className="agent-model-settings__select" value={speechValues[model.language] || speech.voices[model.language]} disabled={busy} onChange={e => setSpeechValues({ ...speechValues, [model.language]: e.target.value })}>
              {model.voices.map(voice => <option key={voice} value={voice}>{voice}</option>)}
            </Select>
            <button type="button" className="secondary" disabled={busy || (model.language === 'fr' && !speech.frenchOk)} onClick={() => void testVoice(model.language)}>Tester la voix</button>
          </div>
        </div>)}
        {!speech && speechStatus === 'loading' && <div className="agent-model-settings__voice-empty" role="status">Chargement des réglages de voix…</div>}
        {!speech && speechStatus === 'error' && <div className="agent-model-settings__voice-empty" role="status">Réglages de voix indisponibles. La lecture vocale reste désactivée tant que la liste n’est pas chargée.</div>}
        {speech && !speech.frenchOk && <div className="agent-model-settings__voice-warning" role="status"><Info size={15} aria-hidden="true" /> Français indisponible sur ce déploiement : la clé Speechify n’est pas configurée.</div>}
      </div>
      <div className="agent-model-settings__actions agent-model-settings__actions--voice">
        <button type="button" className="primary" disabled={busy || !voicesChanged} onClick={() => void saveVoices()}>
          <Save size={15} aria-hidden="true" /> Enregistrer les voix
        </button>
      </div>
    </section>

    {message && <p className="agent-model-settings__message" role="status" aria-live="polite">{message}</p>}
  </div>;
}
