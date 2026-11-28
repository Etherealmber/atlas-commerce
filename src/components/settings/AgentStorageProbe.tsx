import { useState } from 'react';
import { api } from '../../api';

export default function AgentStorageProbe() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const run = async () => {
    setBusy(true); setResult('');
    try {
      const { data } = await api.probeAgentStorage();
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
  return <section><h2>Diagnostic du stockage Agent</h2><p>Teste la clé et une lecture Supabase sans écrire de conversation ni activer le stockage.</p><button type="button" disabled={busy} onClick={() => void run()}>{busy ? 'Vérification…' : 'Vérifier la connexion Agent'}</button>{result && <p role="status">{result}</p>}</section>;
}
