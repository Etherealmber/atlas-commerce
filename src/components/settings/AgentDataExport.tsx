import ConfirmDialog from '../ConfirmDialog';
import { downloadAgentConversationZip } from '../../lib/agentConversationZip';
import { useEffect, useRef, useState } from 'react';
import Select from '../ui/Select';
import { api, getBase } from '../../api';
import { getToken, getUsername } from '../../auth';
import { collectPreviewImageReferences, preparePreviewImageExport } from '../../lib/agentPreviewImageExport';
import { downloadAgentConversation, downloadPreviewAgentImageExport, downloadRecentAgentConversations, type ExportMessage } from '../../lib/agentConversationExport';

type Thread = { id: string; title: string };

/** Export saved server text only; never claim a complete account backup. */
export default function AgentDataExport() {
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [selected, setSelected] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmZip, setConfirmZip] = useState(false);
  const storageMode = useRef('');
  const account = useRef<{ username: string; token: string | null; base: string } | null>(null);
  const invalid = useRef(false);
  const identity = () => ({ username: getUsername(), token: getToken(), base: getBase() });
  const sameAccount = () => {
    const current = identity(); const initial = account.current;
    return !invalid.current && !!initial && !!initial.token?.trim() && !!current.token?.trim() && !!current.username?.trim() && current.username === initial.username && current.token === initial.token && current.base === initial.base;
  };
  useEffect(() => {
    const verify = () => {
      if (account.current && !sameAccount()) {
        invalid.current = true; setConfirmZip(false); setThreads(null); setSelected(''); setNotice('La session a changé. Rechargez la liste.');
      }
    };
    window.addEventListener('storage', verify); window.addEventListener('atlas-profile-changed', verify); window.addEventListener('focus', verify); document.addEventListener('visibilitychange', verify);
    return () => { window.removeEventListener('storage', verify); window.removeEventListener('atlas-profile-changed', verify); window.removeEventListener('focus', verify); document.removeEventListener('visibilitychange', verify); };
  }, []);
  const load = async () => {
    setBusy(true); setNotice(''); setThreads(null); setSelected(''); storageMode.current = ''; account.current = identity(); invalid.current = false;
    try {
      if (!sameAccount()) throw new Error('Connectez-vous pour accéder à vos conversations.');
      const result = await api.listAgentThreads();
      if (!sameAccount()) throw new Error('La session a changé. Rechargez la liste.');
      if (!Array.isArray(result?.data)) throw new Error('Réponse de l’historique invalide.');
      const mode = result.meta?.storage || '';
      if (!['supabase', 'supabase-preview'].includes(mode)) throw new Error('Mode de stockage inconnu.');
      storageMode.current = mode;
      const rows = result.data.filter(t => t && typeof t.id === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(t.id)).slice(0, 20).map(t => ({ id: t.id, title: typeof t.title === 'string' && t.title.trim() ? t.title.slice(0, 100) : 'Conversation' }));
      setThreads(rows); setSelected(rows[0]?.id || '');
      if (result.meta?.unreadable_count || result.meta?.pending_count) setNotice('Certains titres sont indisponibles ou encore en cours de chargement.');
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Historique indisponible.'); }
    finally { setBusy(false); }
  };
  const downloadZip = async () => {
    if (!selected || !threads?.some(t => t.id === selected) || !sameAccount()) { setNotice('Session indisponible. Rechargez la liste.'); return; }
    setBusy(true); setNotice('');
    try {
      const result = await api.getAgentThread(selected);
      if (!sameAccount()) throw new Error('La session a changé. Aucun fichier téléchargé.');
      if (result?.meta?.storage !== storageMode.current || result?.meta?.empty || !Array.isArray(result?.data?.messages)) throw new Error('Conversation indisponible ou mode changé. Aucun fichier téléchargé.');
      {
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
          downloadAgentConversationZip(selectedImages.messages.map(({ role, text, tools, progress, reasoning }) => ({ role, text, ...(tools?.length ? { tools } : {}), ...(progress ? { progress } : {}), ...(reasoning ? { reasoning } : {}) })), []);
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
  const download = async () => {
    if (!selected || !threads?.some(t => t.id === selected)) return;
    if (!sameAccount()) { setThreads(null); setSelected(''); setNotice('La session a changé. Rechargez la liste.'); return; }
    setBusy(true); setNotice('');
    try {
      const result = await api.getAgentThread(selected);
      if (!sameAccount()) throw new Error('La session a changé. Rechargez la liste.');
      if (result?.meta?.storage !== storageMode.current) throw new Error('Le mode de stockage a changé. Rechargez la liste.');
      if (result?.meta?.empty || !Array.isArray(result?.data?.messages)) throw new Error('Conversation indisponible ou supprimée.');
      const messages: ExportMessage[] = result.data.messages.filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string');
      downloadAgentConversation(messages);
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Téléchargement impossible.'); }
    finally { setBusy(false); }
  };
  const downloadPreviewWithImages = async () => {
    if (!['supabase-preview', 'supabase'].includes(storageMode.current) || !selected || !threads?.some(t => t.id === selected) || !sameAccount()) { setNotice('Session ou stockage indisponible. Rechargez la liste.'); return; }
    setBusy(true); setNotice('');
    try {
      const result = await api.getAgentThread(selected);
      if (!sameAccount()) throw new Error('La session a changé. Aucun fichier téléchargé.');
      if (result.meta?.storage !== storageMode.current || result.meta?.empty || typeof result.meta.version !== 'string' || !result.meta.version) throw new Error('Conversation indisponible. Aucun fichier téléchargé.');
      const selectedImages = collectPreviewImageReferences(result.data?.messages);
      const prepared = await preparePreviewImageExport(api, selected, result.meta.version, selectedImages.ids, sameAccount, storageMode.current as 'supabase' | 'supabase-preview');
      if (!sameAccount()) throw new Error('La session a changé. Aucun fichier téléchargé.');
      downloadPreviewAgentImageExport({ messages: selectedImages.messages, images: prepared.images });
      setNotice('Copie JSON non chiffrée téléchargée : gardez-la privée. Les autres données du compte ne sont pas incluses.');
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Téléchargement impossible.'); }
    finally { setBusy(false); }
  };
  const downloadRecent = async () => {
    if (!threads?.length || !sameAccount()) { setNotice('La session a changé. Rechargez la liste.'); return; }
    setBusy(true); setNotice('');
    try {
      const result: Array<{ title: string; messages: ExportMessage[] }> = [];
      for (const thread of threads) {
        if (!sameAccount()) throw new Error('La session a changé. Rechargez la liste.');
        const detail = await api.getAgentThread(thread.id);
        if (!sameAccount()) throw new Error('La session a changé. Rechargez la liste.');
        if (detail?.meta?.storage !== storageMode.current) throw new Error('Le mode de stockage a changé. Aucun fichier n’a été téléchargé.');
        if (detail?.meta?.empty || !Array.isArray(detail?.data?.messages)) throw new Error('Une conversation est indisponible ou supprimée. Aucun fichier n’a été téléchargé.');
        const messages: ExportMessage[] = detail.data.messages.filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string');
        if (!messages.some(m => m.role === 'user')) throw new Error('Une conversation ne contient aucun texte utilisateur. Aucun fichier n’a été téléchargé.');
        result.push({ title: thread.title, messages });
      }
      if (!sameAccount()) throw new Error('La session a changé. Rechargez la liste.');
      downloadRecentAgentConversations(result);
      setNotice(`${result.length} conversation(s) récente(s) téléchargée(s). Ce fichier n’est pas une sauvegarde complète.`);
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Téléchargement impossible.'); }
    finally { setBusy(false); }
  };
  return <div className="agent-data-export">
    <h2>Mes données Agent</h2>
    <p>Le raisonnement peut contenir des données sensibles. Si disponible, il est enregistré avec la conversation, mis en cache non chiffré sur cet appareil et inclus dans l’export ZIP non chiffré. Sans mémoire, l’historique reste utilisé.</p>
    <p>Choisissez une conversation récente enregistrée sur le serveur pour télécharger son texte. Les pièces jointes, le contexte interne, les modifications locales non synchronisées et les autres données du compte ne sont pas inclus.</p>
    <p>La liste est limitée à 20 conversations récentes : ce n’est pas une exportation complète du compte. Le fichier texte exclut les images. Une copie distincte peut inclure jusqu’à 10 images explicitement référencées ; elle n’est pas complète non plus.</p>
    <button type="button" disabled={busy} onClick={() => void load()}>{busy ? 'Chargement…' : 'Charger les conversations récentes'}</button>
    {threads && (threads.length ? <div><label htmlFor="agent-export-thread">Conversation</label> <Select id="agent-export-thread" value={selected} disabled={busy} onChange={e => setSelected(e.target.value)}>{threads.map(t => <option key={t.id} value={t.id} data-no-i18n dir="auto">{t.title}</option>)}</Select> <button type="button" disabled={busy || !selected} onClick={() => void download()}>Télécharger le texte</button> <button type="button" disabled={busy || !selected} onClick={() => { if (sameAccount()) setConfirmZip(true); else setNotice('Session indisponible. Rechargez la liste.'); }}>Télécharger la conversation (ZIP)</button> {['supabase-preview', 'supabase'].includes(storageMode.current) && <button type="button" disabled={busy || !selected} onClick={() => void downloadPreviewWithImages()}>Télécharger les images enregistrées (JSON non chiffré)</button>} <button type="button" disabled={busy} onClick={() => void downloadRecent()}>Télécharger les textes récents (20 max)</button></div> : <p>Aucune conversation récente enregistrée.</p>)}
    {notice && <p role="status">{notice}</p>}
    <ConfirmDialog open={confirmZip} title="Attention : archive privée" message="Le ZIP est non chiffré et peut contenir vos messages, images et raisonnements enregistrés. Après téléchargement, toute personne ayant le fichier peut l’ouvrir sans connexion. Téléchargez-le uniquement sur un appareil de confiance et gardez-le privé." confirmLabel="Télécharger le ZIP" tone="default" onCancel={() => setConfirmZip(false)} onConfirm={() => { setConfirmZip(false); void downloadZip(); }} />
  </div>;
}
