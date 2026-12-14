// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import AgentSecurityPanel from '../components/AgentSecurityPanel';
import { api } from '../api';
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; vi.restoreAllMocks(); });
async function render(isOwner = false, role = 'user') {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
  await act(async () => root.render(createElement(AgentSecurityPanel, { isOwner, role })));
  return host;
}
it('keeps the administrator account list in a loading state until it has been fetched', async () => {
  let resolve!: (value: any) => void;
  vi.spyOn(api, 'getAgentPolicy').mockResolvedValue({ data: { blocked: false, isAdmin: true, dailyUsed: 0, dailyLimit: 1000, weeklyUsed: 0, weeklyLimit: 4000 } });
  vi.spyOn(api, 'getAgentControls').mockReturnValueOnce(new Promise(result => { resolve = result; }) as any);
  const host = await render(true, 'admin');
  expect(host.textContent).toContain('Chargement des comptes…');
  expect(host.textContent).not.toContain('Aucun compte utilisateur répertorié');
  await act(async () => resolve({ data: [] }));
  expect(host.textContent).toContain('Aucun compte utilisateur répertorié.');
});

it('shows the security and quota cards immediately without treating pending data as zero', async () => {
  let resolve!: (value: any) => void;
  vi.spyOn(api, 'getAgentPolicy').mockReturnValueOnce(new Promise(result => { resolve = result; }) as any);
  const host = await render();
  expect(host.textContent).toContain('Atlas Agent & Sécurité');
  expect(host.textContent).toContain('Consommation & quotas');
  expect(host.textContent).toContain('Chargement des quotas');
  expect(host.textContent).not.toContain('0 utilisés');
  expect(host.textContent).not.toContain('Indisponible pour ce compte');
  expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(0);
  await act(async () => resolve({data:{userId:47,blocked:false,isAdmin:false,dailyUsed:0,dailyReserved:0,dailyLimit:40000,weeklyUsed:0,weeklyReserved:0,weeklyLimit:200000}}));
  expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(2);
});

it('shows the real account ID and quota progress in Agent settings', async () => {
  vi.spyOn(api, 'getAgentPolicy').mockResolvedValue({ data: { userId: 47, blocked: false, isAdmin: false, dailyUsed: 100, dailyLimit: 1000, weeklyUsed: 300, weeklyLimit: 4000 } });
  const host = await render();
  expect(host.textContent).toContain('Identifiant du compte Atlas'); expect(host.textContent).toContain('47');
  expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(2);
  expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('100');
  expect(host.textContent).toContain('réservations non suivies');
  expect(host.textContent).not.toContain('0 réservés');
});
it('does not claim access is active if quota status fails', async () => {
  vi.spyOn(api, 'getAgentPolicy').mockRejectedValue(new Error('offline'));
  const host = await render(); expect(host.textContent).toContain('Statut indisponible'); expect(host.textContent).not.toContain('Actif');
});
it('shows recorded administrator usage without claiming completeness or imposing a limit', async () => {
  vi.spyOn(api, 'getAgentPolicy').mockResolvedValue({ data: { blocked: false, isAdmin: true, dailyUsed: 0, dailyLimit: 1000, weeklyUsed: 0, weeklyLimit: 4000 } });
  const host = await render(); expect(host.textContent).toContain('non enregistrés peuvent manquer'); expect(host.textContent).toContain('illimité'); expect(host.querySelector('[role=progressbar]')).toBeNull();
});

it('discards delayed policy from an account that was switched', async () => {
  localStorage.setItem('stock_auth_token','first');
  let resolve!: (value: any) => void;
  vi.spyOn(api,'getAgentPolicy').mockReturnValueOnce(new Promise(r => { resolve=r; })).mockResolvedValueOnce({data:{userId:88,blocked:false,isAdmin:false,dailyUsed:0,dailyLimit:40000,weeklyUsed:0,weeklyLimit:200000}});
  const host=await render();
  await act(async () => {localStorage.setItem('stock_auth_token','second');window.dispatchEvent(new Event('storage'));});
  expect(host.textContent).toContain('88');
  await act(async () => resolve({data:{userId:47,blocked:false,isAdmin:false,dailyUsed:0,dailyLimit:40000,weeklyUsed:0,weeklyLimit:200000}}));
  expect(host.textContent).toContain('88');expect(host.textContent).not.toContain('47');
  localStorage.removeItem('stock_auth_token');
});
it('only mounts experimental charts when the isolated server advertises them', async () => {
  vi.spyOn(api,'getAgentPolicy').mockResolvedValue({data:{userId:47,quotaPreview:true,blocked:false,isAdmin:false,dailyUsed:0,dailyLimit:40000,weeklyUsed:0,weeklyLimit:200000}});
  const preview=vi.spyOn(api,'getAgentQuotaPreview').mockRejectedValue(Error('unavailable'));
  const host=await render();expect(preview).toHaveBeenCalledTimes(1);expect(host.textContent).toContain('aperçu expérimental');expect(host.textContent).toContain('Consommation personnelle indisponible');
});
it('shows reserved tokens separately and includes them in accessible quota progress', async () => {
  vi.spyOn(api, 'getAgentPolicy').mockResolvedValue({data:{blocked:false,isAdmin:false,dailyUsed:90,dailyReserved:10,dailyLimit:100,weeklyUsed:60,weeklyReserved:30,weeklyLimit:100}});
  const host=await render();
  expect(host.textContent).toContain('90 utilisés + 10 réservés');
  expect(host.textContent).toContain('peuvent rester indisponibles');
  expect([...host.querySelectorAll('[role="progressbar"]')].map(e=>e.getAttribute('aria-valuenow'))).toEqual(['100','90']);
});

it('keeps pending local operations when server conversation deletion is confirmed', async () => {
  localStorage.setItem('atlas_agent_v2:pending:account:thread', 'keep pending');
  localStorage.setItem('atlas_agent_pending_v1:other:thread', 'keep other');
  vi.spyOn(api, 'getAgentPolicy').mockResolvedValue({ data: null } as any);
  vi.spyOn(api, 'requestAgentDataOtp').mockResolvedValue({ emailed: true, message: 'Code envoyé' });
  const remove = vi.spyOn(api, 'deleteAgentData').mockResolvedValue({ data: { removed: 2 } });
  const host = await render();
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Supprimer mes conversations serveur'))!.click());
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Confirmer')!.click());
  expect(remove).toHaveBeenCalledOnce();
  expect(localStorage.getItem('atlas_agent_v2:pending:account:thread')).toBe('keep pending');
  expect(localStorage.getItem('atlas_agent_pending_v1:other:thread')).toBe('keep other');
  localStorage.removeItem('atlas_agent_v2:pending:account:thread'); localStorage.removeItem('atlas_agent_pending_v1:other:thread');
});


it('shows the owner UUID in desktop settings', async () => {
  vi.spyOn(api, 'getAgentPolicy').mockResolvedValue({ data: { userId: null, ownerUid: '72e53114-c075-4ec9-9ad0-53b3e3138f7d', blocked: false, isAdmin: true, dailyUsed: 0, dailyLimit: 1000, weeklyUsed: 0, weeklyLimit: 4000 } });
  const host = await render();
  expect(host.textContent).toContain('72e53114-c075-4ec9-9ad0-53b3e3138f7d');
  expect(host.textContent).toContain('Distinct d’un UID Supabase Auth');
});
