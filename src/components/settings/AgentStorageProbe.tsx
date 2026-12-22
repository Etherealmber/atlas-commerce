import { Check as TriageCheck } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { reportCrash } from '../../lib/crashReporter';

function rpcReason(reason: string | undefined): string {
  const details: Record<string, string> = {
    configuration: 'Configuration Supabase serveur absente ou invalide.',
    access_denied: 'Accès Supabase refusé : vérifiez les permissions serveur.',
    endpoint_unavailable: 'Fonction RPC introuvable : vérifiez le projet et les fonctions Agent.',
    upstream: 'Supabase a renvoyé une erreur ; vérifiez sa disponibilité et les journaux sécurisés.',
    network: 'Connexion Supabase indisponible ou expirée.',
    invalid_response: 'Réponse Supabase illisible ou inattendue.',
  };
  return details[reason || ''] || 'Cause inconnue : vérifiez le projet Supabase et les accès serveur.';
}

export default function AgentStorageProbe() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const [mode, setMode] = useState('');
  const [existingResult, setExistingResult] = useState('');
  const [reportNote, setReportNote] = useState('');
  const run = async () => {
    setBusy(true); setResult(''); setMode(''); setExistingResult(''); setReportNote('');
    try {
      const { data } = await api.probeAgentStorage();
      // Only fixed categories are reported; never send server responses, keys or conversation data.
      const known = ['missing', 'invalid_format', 'crypto_unavailable', 'configuration', 'access_denied', 'endpoint_unavailable', 'upstream', 'network', 'invalid_response'];
      const failure = data?.key_self_test === 'fail' ? data.key_error || 'key_self_test' : data?.read_rpc === 'fail' ? data.read_error : data?.list_rpc === 'fail' ? data.list_error : undefined;
      if (failure && (known.includes(failure) || failure === 'key_self_test')) {
        const steps: Record<string, string> = {
          missing: 'La clé de chiffrement Agent est absente. Rechercher la clé existante dans la configuration serveur sécurisée ; ne pas générer ou remplacer une clé sans vérifier les données existantes.',
          invalid_format: 'La clé Agent ne correspond pas au format canonique attendu. Vérifier sa configuration sécurisée et retrouver la clé d’origine ; ne jamais publier sa valeur.',
          crypto_unavailable: 'La clé a un format valide, mais le test cryptographique a échoué. Vérifier le runtime Worker ; le test ne prouve pas la continuité de la clé.',
          key_self_test: 'Le serveur ne précise pas la cause de l’échec de la clé. Mettre à jour le diagnostic avant de conclure.',
          configuration: 'Configuration Supabase du journal manquante ou invalide. Vérifier la configuration serveur sans publier de secrets.',
          access_denied: 'Accès Supabase refusé. Vérifier les permissions serveur et les droits RPC.',
          endpoint_unavailable: 'Fonction RPC Agent introuvable. Vérifier le projet et l’installation des fonctions.',
          upstream: 'Supabase a renvoyé une erreur. Examiner sa disponibilité et les journaux sécurisés.',
          network: 'Connexion Supabase impossible ou expirée. Vérifier la connectivité.',
          invalid_response: 'La réponse Supabase est inattendue. Vérifier le contrat RPC sans publier les données.',
        };
        const stage = data?.key_self_test === 'fail' ? 'clé' : data?.read_rpc === 'fail' ? 'lecture RPC' : 'liste RPC';
        const error = new Error(`Agent storage diagnostic: ${failure}`);
        error.stack = '';
        reportCrash(error, { route: '/settings', componentStack: `Étape : ${stage}. ${steps[failure]} Aucun test d’écriture ni de clé antérieure.` });
        setReportNote('Une tentative de signalement automatique a été lancée avec la catégorie et les étapes de vérification, sans secret ni conversation. La création du ticket dépend de la configuration GitHub et de la disponibilité du service.');
      }
      if (data?.selected_storage === 'r2') setMode('Stockage Agent sélectionné : R2. Le diagnostic ne change pas ce choix.');
      else if (data?.selected_storage === 'supabase' || data?.selected_storage === 'supabase-preview') {
        const label = data.selected_storage === 'supabase' ? 'Supabase' : 'Supabase (aperçu isolé)';
        const advertisement = data.supabase_advertised === true ? 'Capacité Supabase annoncée aux clients.' : data.contract_verified === false ? 'Capacité non annoncée : vérification complète non attestée.' : 'Capacité non annoncée : vérifiez la clé et les lectures.';
        setMode(`Stockage Agent sélectionné : ${label}. ${advertisement}`);
      }
      if (data?.key_self_test === 'pass' && data.read_rpc === 'pass' && data.list_rpc === 'pass') setResult('Clé : autotest réussi. Lecture et liste RPC : réussies. Cela ne vérifie pas les écritures, les images ou une clé antérieure.');
      else if (data?.key_self_test === 'pass' && data.read_rpc === 'pass' && data.list_rpc === 'fail') setResult(`Clé et lecture RPC : réussies. Liste RPC indisponible (${rpcReason(data.list_error)}). Aucune écriture n’a été testée.`);
      else if (data?.key_self_test === 'pass' && data.read_rpc === 'pass') setResult('Clé : autotest réussi. Lecture RPC : réussie ; liste non vérifiée. Cela ne vérifie pas les écritures, les images ou une clé antérieure.');
      else if (data?.key_self_test === 'fail') {
        const reason = data.key_error === 'missing' ? 'La variable serveur AGENT_HISTORY_ENCRYPTION_KEY est absente.' : data.key_error === 'invalid_format' ? 'La clé serveur ne respecte pas le format attendu (32 octets aléatoires encodés en Base64).' : data.key_error === 'crypto_unavailable' ? 'Le test cryptographique serveur a échoué.' : 'La cause précise n’est pas disponible sur ce serveur.';
        setResult(`Autotest de la clé impossible. ${reason} Les lectures Supabase n’ont pas été testées. Ne remplacez jamais une clé existante sans vérifier la récupération des données.`);
      }
      else if (data?.key_self_test === 'pass') {
        setResult(`Clé : autotest réussi. Lecture RPC indisponible. ${rpcReason(data.read_error)}`);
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
  return <section><h2>Diagnostic du stockage Agent</h2><p>Teste la clé et une lecture Supabase sans écrire de conversation ni activer le stockage.</p><button type="button" disabled={busy} onClick={() => void run()}><TriageCheck size={14} aria-hidden="true" />{busy ? 'Vérification…' : 'Vérifier la connexion Agent'}</button><button type="button" disabled={busy} onClick={() => void checkExisting()}><TriageCheck size={14} aria-hidden="true" />Vérifier une conversation existante</button>{mode && <p role="status">{mode}</p>}{result && <p role="status">{result}</p>}{existingResult && <p role="status">{existingResult}</p>}{reportNote && <p role="status">{reportNote}</p>}</section>;
}
