import { useState } from 'react';
import { api } from '../../api';

export default function AgentStorageProbe() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const [mode, setMode] = useState('');
  const [existingResult, setExistingResult] = useState('');
  const run = async () => {
    setBusy(true); setResult(''); setMode('');
    try {
      const { data } = await api.probeAgentStorage();
      if (data?.selected_storage === 'r2') setMode('Stockage Agent sélectionné : R2. Le diagnostic ne change pas ce choix.');
      else if (data?.selected_storage === 'supabase' || data?.selected_storage === 'supabase-preview') {
        const label = data.selected_storage === 'supabase' ? 'Supabase' : 'Supabase (aperçu isolé)';
        const advertisement = data.supabase_advertised === true ? 'Capacité Supabase annoncée aux clients.' : data.contract_verified === false ? 'Capacité non annoncée : vérification complète non attestée.' : 'Capacité non annoncée : vérifiez la clé et les lectures.';
        setMode(`Stockage Agent sélectionné : ${label}. ${advertisement}`);
      }
      if (data?.key_self_test === 'pass' && data.read_rpc === 'pass' && data.list_rpc === 'pass') setResult('Clé : autotest réussi. Lecture et liste RPC : réussies. Cela ne vérifie pas les écritures, les images ou une clé antérieure.');
      else if (data?.key_self_test === 'pass' && data.read_rpc === 'pass' && data.list_rpc === 'fail') setResult('Clé et lecture RPC : réussies. Liste RPC indisponible ; vérifiez le projet et les permissions serveur. Aucune écriture n’a été testée.');
      else if (data?.key_self_test === 'pass' && data.read_rpc === 'pass') setResult('Clé : autotest réussi. Lecture RPC : réussie ; liste non vérifiée. Cela ne vérifie pas les écritures, les images ou une clé antérieure.');
      else if (data?.key_self_test === 'fail') setResult('Autotest de la clé impossible. Vérifiez la configuration serveur sans remplacer une clé existante.');
      else if (data?.key_self_test === 'pass') {
        const details: Record<string, string> = {
          configuration: 'Configuration Supabase serveur absente ou invalide.',
          access_denied: 'Accès Supabase refusé : vérifiez les permissions serveur.',
          endpoint_unavailable: 'Point RPC introuvable : vérifiez le projet et les fonctions Agent.',
          upstream: 'Service Supabase indisponible ou réponse en erreur.',
          network: 'Connexion Supabase indisponible ou expirée.',
          invalid_response: 'Réponse Supabase illisible ou inattendue.',
        };
        setResult(`Clé : autotest réussi. Lecture RPC indisponible. ${details[data.read_error || ''] || 'Vérifiez le projet Supabase et les accès serveur.'}`);
      }
      else setResult('Diagnostic indisponible. Vérifiez la connexion et vos droits.');
    } catch { setResult('Diagnostic indisponible. Vérifiez la connexion et vos droits.'); }
    finally { setBusy(false); }
  };
  const checkExisting = async () => {
    setBusy(true); setExistingResult('');
    try {
      const { data } = await api.probeExistingAgentKey();
      if (data?.result === 'verified') setExistingResult('Une conversation active de votre compte a pu être déchiffrée. Cela ne vérifie pas toutes les conversations ni les écritures.');
      else if (data?.result === 'no_sample') setExistingResult('Aucune conversation active disponible pour vérifier une clé antérieure.');
      else setExistingResult('Vérification non concluante : la connexion, la clé ou les données peuvent être en cause. Ne remplacez pas la clé.');
    } catch { setExistingResult('Vérification indisponible. Aucun changement effectué.'); }
    finally { setBusy(false); }
  };
  return <section><h2>Diagnostic du stockage Agent</h2><p>Teste la clé et une lecture Supabase sans écrire de conversation ni activer le stockage.</p><button type="button" disabled={busy} onClick={() => void run()}>{busy ? 'Vérification…' : 'Vérifier la connexion Agent'}</button><button type="button" disabled={busy} onClick={() => void checkExisting()}>Vérifier une conversation existante</button>{mode && <p role="status">{mode}</p>}{result && <p role="status">{result}</p>}{existingResult && <p role="status">{existingResult}</p>}</section>;
}
