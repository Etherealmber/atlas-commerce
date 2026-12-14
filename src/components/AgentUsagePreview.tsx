import { useEffect, useState } from 'react';
import { api } from '../api';
import { getToken } from '../auth';
import { getApiBase } from '../config';
import { sumUsagePreview, validateUsagePreview, type AdminUsageRow, type UsageRow, type UsageTotal } from '../lib/agentUsagePreview';

function UsageTable({ title, totals }: { title: string; totals: UsageTotal[] }) {
  const max = Math.max(1, ...totals.map(row => row.inputTokens + row.outputTokens));
  return <section className="agent-usage-preview__table-section">
    <h4>{title}</h4>
    {!totals.length ? <p>Aucun appel enregistré pour cette période.</p> : <div className="agent-usage-preview__table-wrap"><table>
      <thead><tr><th>Groupe</th><th>Appels API</th><th>Entrée</th><th>Cache connu</th><th>Sortie</th><th>Jetons</th></tr></thead>
      <tbody>{totals.map(row => <tr key={row.key}>
        <td><bdi>{row.key}</bdi></td><td>{row.calls}</td><td>{row.inputTokens}</td>
        <td>{row.cachedTokens === null ? 'Inconnu' : row.cachedUnknownCalls ? `Au moins ${row.cachedTokens}` : row.cachedTokens}{row.cachedUnknownCalls > 0 ? ` (${row.cachedUnknownCalls} appel(s) sans donnée)` : ''}</td>
        <td>{row.outputTokens}</td><td><meter min={0} max={max} value={row.inputTokens + row.outputTokens} aria-label={`Jetons pour ${row.key}`} /> {row.inputTokens + row.outputTokens}</td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

function UsageSkeleton({ label }: { label: string }) {
  return <div className="agent-usage-preview__skeleton" role="status"><span>{label}</span><i /><i /><i /></div>;
}

/** Visible only when the isolated test Worker explicitly advertises the preview. */
export default function AgentUsagePreview({ isAdmin }: { isAdmin: boolean }) {
  const [personal, setPersonal] = useState<UsageRow[] | null>(null);
  const [admin, setAdmin] = useState<AdminUsageRow[] | null>(null);
  const [quota, setQuota] = useState<{ dailyUsed: number; dailyReserved: number; weeklyUsed: number; weeklyReserved: number } | null>(null);
  const [personalError, setPersonalError] = useState(false);
  const [adminError, setAdminError] = useState(false);

  useEffect(() => {
    let generation = 0, alive = true;
    const load = () => {
      const n = ++generation, token = getToken(), base = getApiBase();
      const current = () => alive && n === generation && token === getToken() && base === getApiBase();
      setPersonal(null); setAdmin(null); setQuota(null); setPersonalError(false); setAdminError(false);
      void api.getAgentQuotaPreview().then(result => {
        if (!current()) return;
        const rows = validateUsagePreview(result?.data?.usage, false) as UsageRow[];
        const q = result?.data?.status;
        if (!q || ![q.dailyUsed, q.dailyReserved, q.weeklyUsed, q.weeklyReserved].every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error('invalid quota');
        sumUsagePreview(rows, row => row.model);
        setQuota(q); setPersonal(rows);
      }).catch(() => { if (current()) setPersonalError(true); });
      if (isAdmin) void api.getAgentAdminUsagePreview().then(result => {
        if (!current()) return;
        const rows = validateUsagePreview(result?.data?.usage, true) as AdminUsageRow[];
        sumUsagePreview(rows, row => (row as AdminUsageRow).account);
        sumUsagePreview(rows, row => row.model);
        sumUsagePreview(rows, () => 'Tous');
        setAdmin(rows);
      }).catch(() => { if (current()) setAdminError(true); });
    };
    load();
    window.addEventListener('storage', load);
    window.addEventListener('atlas-profile-changed', load);
    return () => {
      alive = false; generation++;
      window.removeEventListener('storage', load);
      window.removeEventListener('atlas-profile-changed', load);
    };
  }, [isAdmin]);

  const loading = (!personal && !personalError) || (isAdmin && !admin && !adminError);
  return <div className="agent-usage-preview" aria-label="Aperçu expérimental de consommation Agent" aria-busy={loading}>
    <header><div><p className="agent-settings__eyebrow">ENVIRONNEMENT DE TEST</p><h3>Consommation Agent · aperçu expérimental</h3></div><span className="agent-settings__section-meta">Pas le quota de production</span></header>
    <p>Test isolé uniquement, 30 derniers jours glissants en UTC. Les anciennes consommations détaillées ne sont pas disponibles. Ces chiffres ne déterminent pas le quota de production.</p>
    {personalError ? <p className="agent-settings__error" role="alert">Consommation personnelle indisponible.</p> : !personal || !quota ? <UsageSkeleton label="Chargement de la consommation personnelle…" /> : <>
      <p className="agent-usage-preview__totals">Jour : {quota.dailyUsed.toLocaleString('fr-FR')} utilisés + {quota.dailyReserved.toLocaleString('fr-FR')} réservés / 40 000 · Semaine : {quota.weeklyUsed.toLocaleString('fr-FR')} utilisés + {quota.weeklyReserved.toLocaleString('fr-FR')} réservés / 200 000</p>
      <UsageTable title="Mes modèles" totals={sumUsagePreview(personal, row => row.model)} />
    </>}
    {isAdmin && (adminError ? <p className="agent-settings__error" role="alert">Consommation globale indisponible.</p> : !admin ? <UsageSkeleton label="Chargement de la consommation globale…" /> : <>
      <UsageTable title="Tous les comptes" totals={sumUsagePreview(admin, () => 'Tous')} />
      <UsageTable title="Par compte" totals={sumUsagePreview(admin, row => (row as AdminUsageRow).account)} />
      <UsageTable title="Par modèle" totals={sumUsagePreview(admin, row => row.model)} />
    </>)}
  </div>;
}
