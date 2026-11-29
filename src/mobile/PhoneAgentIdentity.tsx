import { useEffect, useState } from 'react';
import { api } from '../api';
import { getToken } from '../auth';
import { getApiBase } from '../config';
import AgentUsagePreview from '../components/AgentUsagePreview';

type Identity = { state: 'loading' | 'unavailable'; quotaPreview?: boolean; isAdmin?: boolean } | { state: 'ready'; id: number; quotaPreview?: boolean; isAdmin?: boolean };

/** This is the existing D1 account ID, not a Supabase Auth UID. */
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
        const id = result?.data?.userId;
        setIdentity(typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? { state: 'ready', id, quotaPreview: result.data.quotaPreview, isAdmin: result.data.isAdmin } : { state: 'unavailable', quotaPreview: result.data.quotaPreview, isAdmin: result.data.isAdmin });
      }).catch(() => { if (stillCurrent()) setIdentity({ state: 'unavailable' }); });
    };
    load();
    window.addEventListener('storage', load);
    window.addEventListener('atlas-profile-changed', load);
    return () => { mounted = false; generation++; window.removeEventListener('storage', load); window.removeEventListener('atlas-profile-changed', load); };
  }, []);
  return <section className="ph-settings-card" aria-label="Identifiant du compte">
    <h2>Identifiant du compte</h2>
    <div className="ph-settings-row"><span>Identifiant utilisateur (D1)</span><strong role="status">{identity.state === 'loading' ? 'Chargement…' : identity.state === 'ready' ? <bdi>{identity.id}</bdi> : 'Indisponible pour ce compte'}</strong></div>
    <p className="ph-settings-hint">Cet identifiant correspond au compte Atlas ; ce n’est pas un identifiant Supabase Auth.</p>
    {identity.quotaPreview === true && <AgentUsagePreview isAdmin={identity.isAdmin === true} />}
  </section>;
}
