import { Download as FollowDownload } from 'lucide-react';
import { ArrowLeft as SweepArrowLeft } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import ConfirmDialog from '../ConfirmDialog';
import { api, getBase } from '../../api';
import { getToken, getUsername } from '../../auth';
import { buildAgentDataArchive, downloadAgentDataArchive } from '../../lib/agentDataArchive';

/** Address verification and a session-bound, single-use emailed download link. */
export default function AgentDataExport() {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'request' | 'verify'>('request');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [link, setLink] = useState(() => typeof window === 'undefined' ? '' : /^#agent-export=([a-f0-9]{64})$/.exec(window.location.hash)?.[1] || '');
  const identity = useRef({ username:getUsername(), token:getToken(), base:getBase() });
  const sameAccount = () => !!identity.current.token && !!identity.current.username && identity.current.token === getToken() && identity.current.username === getUsername() && identity.current.base === getBase();
  useEffect(() => {
    // Keep the secret out of history and referrers while the page is open.
    if (link && window.location.hash.startsWith('#agent-export=')) window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
    const check=()=>{ if (!sameAccount()) { setLink(''); setConfirm(false); setStep('request'); setCode(''); setNotice('La session a changé. Recommencez la demande.'); } };
    window.addEventListener('storage',check); window.addEventListener('focus',check); window.addEventListener('atlas-profile-changed',check);
    return ()=>{window.removeEventListener('storage',check);window.removeEventListener('focus',check);window.removeEventListener('atlas-profile-changed',check);};
  }, []);
  const request = async () => {
    if (!sameAccount()) { setNotice('Connectez-vous pour demander vos données.'); return; }
    setBusy(true); setNotice('');
    try { const result=await api.requestAgentDataEmail(email); if (!sameAccount()) throw new Error('La session a changé.'); if (!result.data?.verificationSent) throw new Error('Envoi indisponible.'); setStep('verify'); setNotice('Le code a été accepté par le service d’envoi. Consultez votre messagerie et vos courriers indésirables.'); }
    catch (e) { setNotice(e instanceof Error ? e.message : 'Envoi impossible.'); } finally { setBusy(false); }
  };
  const verify = async () => {
    if (!sameAccount()) { setNotice('La session a changé.'); return; }
    setBusy(true);setNotice('');
    try { const result=await api.confirmAgentDataEmail(code.trim()); if (!sameAccount()) throw new Error('La session a changé.'); if (!result.data?.linkSent) throw new Error('Envoi indisponible.'); setCode('');setStep('request');setNotice('Le lien a été accepté par le service d’envoi. Il peut prendre jusqu’à une minute : vérifiez aussi les courriers indésirables. Connectez-vous au même compte avant de l’ouvrir.'); }
    catch (e) { setNotice(e instanceof Error ? e.message : 'Vérification impossible.'); } finally {setBusy(false);}
  };
  const download=async()=>{
    if (!sameAccount() || !link) {setNotice('Connectez-vous au compte ayant demandé ce lien.');return;}
    setBusy(true);setNotice('');const token=link;
    try {
      const result=await api.redeemAgentDataLink(token); if (!sameAccount() || !result.data?.authorized) throw new Error('Lien indisponible ou session modifiée.');
      setLink(''); // One use, even if a later archive operation fails.
      const archive=await buildAgentDataArchive(api,sameAccount);
      if (!sameAccount()) throw new Error('La session a changé. Aucun fichier téléchargé.');
      downloadAgentDataArchive(archive.bytes);
      setNotice(`Archive téléchargée : ${archive.conversations} conversation(s). ${archive.omitted ? `Images indisponibles pour ${archive.omitted} conversation(s). ` : ''}Gardez ce fichier non chiffré privé.`);
    } catch (e) {setNotice(`${e instanceof Error ? e.message : 'Téléchargement impossible.'} Si le lien a été utilisé, demandez-en un nouveau.`);} finally {setBusy(false);}
  };
  return <div className="agent-data-export">
    <h2>Mes données Agent</h2>
    <p>Demandez un lien valable une heure. La connexion au même compte est nécessaire ; le lien ne peut servir qu’une fois.</p>
    <p>Le ZIP contient les conversations serveur récentes disponibles (20 maximum), leurs raisonnements enregistrés et les images accessibles. Les brouillons locaux, autres pièces jointes et autres données du compte ne sont pas inclus. Les images indisponibles sont signalées.</p>
    {link ? <button type="button" disabled={busy} onClick={()=>setConfirm(true)}>Télécharger mes données (ZIP)</button> : step === 'request' ? <div>
      <label htmlFor="agent-data-email">Adresse email si aucune adresse n’est enregistrée</label>
      <input id="agent-data-email" type="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} disabled={busy} />
      <button type="button" disabled={busy} onClick={()=>void request()}><FollowDownload size={14} aria-hidden="true" />Demander mes données</button>
    </div> : <div>
      <label htmlFor="agent-data-code">Code de vérification reçu par email</label>
      <input id="agent-data-code" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={e=>setCode(e.target.value)} disabled={busy} />
      <button type="button" disabled={busy || !/^\d{8}$/.test(code)} onClick={()=>void verify()}>Vérifier et envoyer le lien</button>
      <button type="button" disabled={busy} onClick={()=>{setStep('request');setCode('');}}><SweepArrowLeft size={14} aria-hidden="true" />Retour</button>
    </div>}
    {notice && <p role="status">{notice}</p>}
    <ConfirmDialog open={confirm} title="Attention : archive privée" message="Le ZIP n’est pas chiffré et peut contenir vos messages, images et raisonnements. Toute personne possédant ce fichier pourra l’ouvrir sans connexion. Utilisez un appareil de confiance et gardez-le privé." confirmLabel="Télécharger le ZIP" tone="default" onCancel={()=>setConfirm(false)} onConfirm={()=>{setConfirm(false);void download();}} />
  </div>;
}
