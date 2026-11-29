import { useEffect, useState } from 'react';
import { api } from '../api';
import { getToken } from '../auth';
import { getApiBase } from '../config';
import { sumUsagePreview, validateUsagePreview, type AdminUsageRow, type UsageRow, type UsageTotal } from '../lib/agentUsagePreview';

function UsageTable({ title, totals }: {title:string; totals:UsageTotal[]}) {
  const max=Math.max(1,...totals.map(row=>row.inputTokens+row.outputTokens));
  return <section><h4>{title}</h4>{!totals.length ? <p>Aucun appel enregistré pour cette période.</p> : <div style={{overflowX:'auto'}}><table><thead><tr><th>Groupe</th><th>Appels API</th><th>Entrée</th><th>Cache connu</th><th>Sortie</th><th>Jetons</th></tr></thead><tbody>{totals.map(row=><tr key={row.key}><td><bdi>{row.key}</bdi></td><td>{row.calls}</td><td>{row.inputTokens}</td><td>{row.cachedTokens === null ? 'Inconnu' : row.cachedUnknownCalls ? `Au moins ${row.cachedTokens}` : row.cachedTokens}{row.cachedUnknownCalls > 0 ? ` (${row.cachedUnknownCalls} appel(s) sans donnée)` : ''}</td><td>{row.outputTokens}</td><td><meter min={0} max={max} value={row.inputTokens+row.outputTokens} aria-label={`Jetons pour ${row.key}`} /> {row.inputTokens+row.outputTokens}</td></tr>)}</tbody></table></div>}</section>;
}

/** Visible only when the isolated test Worker explicitly advertises the preview. */
export default function AgentUsagePreview({ isAdmin }: {isAdmin:boolean}) {
  const [personal,setPersonal]=useState<UsageRow[] | null>(null);
  const [admin,setAdmin]=useState<AdminUsageRow[] | null>(null);
  const [quota,setQuota]=useState<{dailyUsed:number;dailyReserved:number;weeklyUsed:number;weeklyReserved:number}|null>(null);
  const [personalError,setPersonalError]=useState(false);const [adminError,setAdminError]=useState(false);
  useEffect(()=>{
    let generation=0,alive=true;
    const load=()=>{
      const n=++generation,token=getToken(),base=getApiBase();
      const current=()=>alive && n===generation && token===getToken() && base===getApiBase();
      setPersonal(null);setAdmin(null);setQuota(null);setPersonalError(false);setAdminError(false);
      void api.getAgentQuotaPreview().then(result=>{
        if(!current()) return;
        const rows=validateUsagePreview(result?.data?.usage,false) as UsageRow[];
        const q=result?.data?.status;
        if(!q || ![q.dailyUsed,q.dailyReserved,q.weeklyUsed,q.weeklyReserved].every(v=>Number.isSafeInteger(v)&&v>=0)) throw new Error('invalid quota');
        // Validate aggregation before displaying any subset.
        sumUsagePreview(rows,r=>r.model);setQuota(q);setPersonal(rows);
      }).catch(()=>{if(current())setPersonalError(true);});
      if(isAdmin) void api.getAgentAdminUsagePreview().then(result=>{
        if(!current())return;
        const rows=validateUsagePreview(result?.data?.usage,true) as AdminUsageRow[];
        sumUsagePreview(rows,r=>(r as AdminUsageRow).account);sumUsagePreview(rows,r=>r.model);sumUsagePreview(rows,()=> 'Tous');setAdmin(rows);
      }).catch(()=>{if(current())setAdminError(true);});
    };
    load();window.addEventListener('storage',load);window.addEventListener('atlas-profile-changed',load);
    return ()=>{alive=false;generation++;window.removeEventListener('storage',load);window.removeEventListener('atlas-profile-changed',load);};
  },[isAdmin]);
  return <div aria-label="Aperçu expérimental de consommation Agent">
    <h3>Consommation Agent · aperçu expérimental</h3>
    <p>Test isolé uniquement, 30 derniers jours glissants en UTC. Les anciennes consommations détaillées ne sont pas disponibles. Ce n’est pas le quota de production.</p>
    {personalError ? <p role="status">Consommation personnelle indisponible.</p> : !personal || !quota ? <p>Chargement…</p> : <><p>Jour : {quota.dailyUsed} utilisés + {quota.dailyReserved} réservés / 40 000 · Semaine : {quota.weeklyUsed} utilisés + {quota.weeklyReserved} réservés / 200 000</p><UsageTable title="Mes modèles" totals={sumUsagePreview(personal,r=>r.model)} /></>}
    {isAdmin && (adminError ? <p role="status">Consommation globale indisponible.</p> : !admin ? <p>Chargement global…</p> : <><UsageTable title="Tous les comptes" totals={sumUsagePreview(admin,()=> 'Tous')} /><UsageTable title="Par compte" totals={sumUsagePreview(admin,r=>(r as AdminUsageRow).account)} /><UsageTable title="Par modèle" totals={sumUsagePreview(admin,r=>r.model)} /></>)}
  </div>;
}
