import { useEffect, useRef, useState } from 'react';
import Select from '../ui/Select';
import { api, getBase } from '../../api';
import { getToken, getUsername } from '../../auth';
import { collectPreviewImageReferences, preparePreviewImageExport } from '../../lib/agentPreviewImageExport';
import { downloadAgentConversationZip } from '../../lib/agentConversationZip';

type Thread = { id: string; title: string };

/** Export saved server text only; never claim a complete account backup. */
export default function AgentDataExport() {
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [selected, setSelected] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const storageMode = useRef('');
  const account = useRef<{ username: string; token: string | null; base: string } | null>(null);
  const invalid = useRef(false);
  const identity = () => ({ username: getUsername(), token: getToken(), base: getBase() });
  const sameAccount = () => {
    const current = identity(); const initial = account.current;
    return !invalid.current && !!initial && current.username === initial.username && current.token === initial.token && current.base === initial.base;
  };
  useEffect(() => {
    const verify = () => {
      if (account.current && !sameAccount()) {
        invalid.current = true; setThreads(null); setSelected(''); setNotice('La session a changé. Rechargez la liste.');
      }
    };
    window.addEventListener('storage', verify); window.addEventListener('atlas-profile-changed', verify); window.addEventListener('focus', verify); document.addEventListener('visibilitychange', verify);
    return () => { window.removeEventListener('storage', verify); window.removeEventListener('atlas-profile-changed', verify); window.removeEventListener('focus', verify); document.removeEventListener('visibilitychange', verify); };
  }, []);
  const load = async () => {
    setBusy(true); setNotice(''); setThreads(null); setSelected(''); storageMode.current = ''; account.current = identity(); invalid.current = false;
    try {
      const result = await api.listAgentThreads();
      if (!sameAccount()) throw new Error('La session a changé. Rechargez la liste.');
      if (!Array.isArray(result?.data)) throw new Error('Réponse de l’historique invalide.');
      const mode = result.meta?.storage || 'r2';
      if (!['r2', 'supabase', 'supabase-preview'].includes(mode)) throw new Error('Mode de stockage inconnu.');
      storageMode.current = mode;
      const rows = result.data.filter(t => t && typeof t.id === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(t.id)).slice(0, 20).map(t => ({ id: t.id, title: typeof t.title === 'string' && t.title.trim() ? t.title.slice(0, 100) : 'Conversation' }));
      setThreads(rows); setSelected(rows[0]?.id || '');
      if (result.meta?.unreadable_count || result.meta?.pending_count) setNotice('Certains titres sont indisponibles ou encore en cours de chargement.');
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Historique indisponible.'); }
    finally { setBusy(false); }
  };
  const download = async () => {
    if (!selected || !threads?.some(t => t.id === selected) || !sameAccount()) { setNotice('Session indisponible. Rechargez la liste.'); return; }
    setBusy(true); setNotice('');
    try {
      const result = await api.getAgentThread(selected);
      if (!sameAccount()) throw new Error('La session a changé. Aucun fichier téléchargé.');
      if ((result?.meta?.storage || 'r2') !== storageMode.current || result?.meta?.empty || !Array.isArray(result?.data?.messages)) throw new Error('Conversation indisponible ou mode changé. Aucun fichier téléchargé.');
      if (storageMode.current === 'r2') {
        downloadAgentConversationZip(result.data.messages);
      } else {
        if (typeof result.meta?.version !== 'string' || !result.meta.version) throw new Error('Version de conversation indisponible.');
        const selectedImages = collectPreviewImageReferences(result.data.messages, true);
        let prepared: { images: Array<{ id: string; data_url: string }> };
        try {
          prepared = selectedImages.ids.length ? await preparePreviewImageExport(api, selected, result.meta.version, selectedImages.ids, sameAccount, storageMode.current as 'supabase' | 'supabase-preview') : { images: [] };
        } catch {
          // Never export an old snapshot or data from a replaced session.
          if (!sameAccount()) throw new Error('La session a changé. Aucun fichier téléchargé.');
          const current = await api.getAgentThread(selected);
          if (!sameAccount()) throw new Error('La session a changé. Aucun fichier téléchargé.');
          if (current.meta?.storage !== storageMode.current || current.meta?.empty || current.meta?.version !== result.meta.version || !Array.isArray(current.data?.messages)) throw new Error('La conversation a changé ou est indisponible. Aucun fichier téléchargé.');
          downloadAgentConversationZip(selectedImages.messages.map(({ role, text, tools, progress }) => ({ role, text, ...(tools?.length ? { tools } : {}), ...(progress ? { progress } : {}) })), []);
          setNotice('Images indisponibles ou invalides : archive contenant uniquement le texte téléchargée. Gardez-la privée.');
          return;
        }
        if (!sameAccount()) throw new Error('La session a changé. Aucun fichier téléchargé.');
        downloadAgentConversationZip(selectedImages.messages, prepared.images);
      }
      setNotice('Archive non chiffrée téléchargée : gardez-la privée. Elle ne contient pas les autres données du compte.');
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Téléchargement impossible.'); }
    finally { setBusy(false); }
  };
  return <div className="agent-data-export">
    <h2>Mes données Agent</h2>
    <p>Choisissez une conversation récente enregistrée. Le ZIP non chiffré contient une page HTML et les images enregistrées associées : gardez-le privé. Il ne comprend ni les modifications locales non synchronisées ni les autres données du compte. La liste est limitée à 20 conversations : ce n’est pas une exportation complète.</p>
    <button type="button" disabled={busy} onClick={() => void load()}>{busy ? 'Chargement…' : 'Charger les conversations récentes'}</button>
    {threads && (threads.length ? <div><label htmlFor="agent-export-thread">Conversation</label> <Select id="agent-export-thread" value={selected} disabled={busy} onChange={e => setSelected(e.target.value)}>{threads.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</Select> <button type="button" disabled={busy || !selected} onClick={() => void download()}>Télécharger la conversation (ZIP)</button></div> : <p>Aucune conversation récente enregistrée.</p>)}
    {notice && <p role="status">{notice}</p>}
  </div>;
}
