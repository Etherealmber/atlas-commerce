import { useEffect, useState } from 'react';
import { api } from '../api';
import { getToken } from '../auth';
import { getApiBase } from '../config';
import AgentUsagePreview from '../components/AgentUsagePreview';

type Identity = { state: 'loading' | 'unavailable'; quotaPreview?: boolean; isAdmin?: boolean } | { state: 'ready'; id: number | string; quotaPreview?: boolean; isAdmin?: boolean };

/** D1 account identifier; the owner UUID is not a Supabase Auth UID. */
export default function PhoneAgentIdentity() {
  const [identity, setIdentity] = useState<Identity>({ state: 'loading' });
  useEffect(() => {
    let generation = 0;
    let mounted = true;
    const load = () => {
      const current = ++generation;
      const token = getToken();
      const origin = getApiBase();
      setIdentity({ state: 'loading' });
      const stillCurrent = () => mounted && generation === current && getToken() === token && getApiBase() === origin;
      if (!token) { setIdentity({ state: 'unavailable' }); return; }
      void api.getAgentPolicy().then(result => {
        if (!stillCurrent()) return;
        const id = result?.data?.ownerUid || result?.data?.userId;
        setIdentity((typeof id === 'number' && Number.isSafeInteger(id) && id > 0) || (typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) ? { state: 'ready', id, quotaPreview: result.data.quotaPreview, isAdmin: result.data.isAdmin } : { state: 'unavailable', quotaPreview: result.data.quotaPreview, isAdmin: result.data.isAdmin });
      }).catch(() => { if (stillCurrent()) setIdentity({ state: 'unavailable' }); });
    };
    load();
    window.addEventListener('storage', load);
    window.addEventListener('atlas-profile-changed', load);
    return () => { mounted = false; generation++; window.removeEventListener('storage', load); window.removeEventListener('atlas-profile-changed', load); };
  }, []);
  return <section className="ph-settings-card" aria-label="Identifiant du compte">
    <h2>Identifiant du compte</h2>
    <div className="ph-settings-row"><span>Identifiant du compte Atlas (D1)</span><strong role="status">{identity.state === 'loading' ? 'Chargement…' : identity.state === 'ready' ? <bdi dir="ltr" translate="no" style={{ overflowWrap: 'anywhere', fontFamily: 'monospace' }}>{identity.id}</bdi> : 'Indisponible pour ce compte'}</strong></div>
    <p className="ph-settings-hint">Identifiant Atlas enregistré dans D1 : UUID pour le propriétaire, numéro pour les autres comptes ; ce n’est pas un identifiant Supabase Auth.</p>
    {identity.quotaPreview === true && <AgentUsagePreview isAdmin={identity.isAdmin === true} />}
  </section>;
}
