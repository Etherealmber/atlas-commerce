// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import DatabaseHealth from '../components/settings/DatabaseHealth';
import DbMigrationPanel from '../components/DbMigrationPanel';

afterEach(() => vi.restoreAllMocks());
it('shows panel and pending skeletons before any provider response without inventing zero/empty data', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 let resolveHealth!: (value: any) => void;
 let resolveMode!: (value: any) => void;
 let resolveAgent!: (value: any) => void;
 let resolveAssist!: (value: any) => void;
 vi.spyOn(api,'getSystemHealth').mockReturnValue(new Promise(resolve => { resolveHealth = resolve; }) as any);
 vi.spyOn(api,'getJournalMode').mockReturnValue(new Promise(resolve => { resolveMode = resolve; }) as any);
 vi.spyOn(api,'probeAgentStorage').mockReturnValue(new Promise(resolve => { resolveAgent = resolve; }) as any);
 vi.spyOn(api,'assistStatus').mockReturnValue(new Promise(resolve => { resolveAssist = resolve; }) as any);
 const host=document.createElement('div'); document.body.appendChild(host); const root=createRoot(host);
 try {
  await act(async()=>root.render(createElement(DatabaseHealth)));
  expect(host.textContent).toContain('Base de données');
  expect(host.textContent).toContain('Vérification…');
  expect(host.querySelectorAll('.database-status__card-skeleton')).toHaveLength(4);
  expect(host.textContent).not.toContain('0 événement(s)');
  expect(host.textContent).not.toContain('Aucun');
  await act(async()=>{
   resolveHealth({data:{d1:true}});
   resolveMode({data:{mode:'r2'}});
   resolveAgent({data:{key_self_test:'pass',read_rpc:'pass',list_rpc:'pass',selected_storage:'r2',storage_mode_changed:false,write_test_performed:false}});
   resolveAssist({data:{configured:true}});
  });
  expect(host.textContent).toContain('R2 sélectionné');
 } finally { await act(async()=>root.unmount()); host.remove(); }
});

it('shows bounded read-only D1, journal queue and Agent status without claiming writes are verified', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 vi.spyOn(api,'assistStatus').mockResolvedValue({data:{configured:true}});
 vi.spyOn(api,'getSystemHealth').mockResolvedValue({data:{d1:true}});
 vi.spyOn(api,'getJournalMode').mockResolvedValue({data:{mode:'supabase'}});
 vi.spyOn(api,'getJournalBufferStatus').mockResolvedValue({data:{pending_at_least:2,has_more:false,backend:'rivet',scheduled_drain:'every-15-minutes'}});
 vi.spyOn(api,'probeAgentStorage').mockResolvedValue({data:{key_self_test:'pass',read_rpc:'pass',list_rpc:'pass',selected_storage:'supabase',storage_mode_changed:false,write_test_performed:false}});
 const host=document.createElement('div'); document.body.appendChild(host); const root=createRoot(host);
 try {
  await act(async()=>root.render(createElement(DatabaseHealth)));
  expect(host.textContent).toContain('Lecture vérifiée'); expect(host.textContent).toContain('2 événement(s)');
  expect(host.textContent).toContain('écritures'); expect(host.textContent).toContain('ne sont pas vérifiées');
 } finally { await act(async()=>root.unmount()); host.remove(); }
});
it('does not claim health when checks fail', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 vi.spyOn(api,'assistStatus').mockRejectedValue(new Error('offline'));
 vi.spyOn(api,'getSystemHealth').mockRejectedValue(new Error('offline'));
 vi.spyOn(api,'getJournalMode').mockResolvedValue({data:{mode:'supabase'}});
 vi.spyOn(api,'getJournalBufferStatus').mockRejectedValue(new Error('offline'));
 vi.spyOn(api,'probeAgentStorage').mockRejectedValue(new Error('offline'));
 const host=document.createElement('div'); document.body.appendChild(host); const root=createRoot(host);
 try { await act(async()=>root.render(createElement(DatabaseHealth))); expect(host.textContent).toContain('État partiel'); expect(host.textContent).toContain('indisponible'); }
 finally { await act(async()=>root.unmount()); host.remove(); }
});
it('offers safe navigation and an opt-in refresh without launching management actions', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 vi.spyOn(api,'assistStatus').mockResolvedValue({data:{configured:true}});
 const health = vi.spyOn(api,'getSystemHealth').mockResolvedValue({data:{d1:true}});
 vi.spyOn(api,'getJournalMode').mockResolvedValue({data:{mode:'r2'}});
 vi.spyOn(api,'probeAgentStorage').mockResolvedValue({data:{key_self_test:'pass',read_rpc:'pass',list_rpc:'pass',selected_storage:'supabase',storage_mode_changed:false,write_test_performed:false}});
 const navigate = vi.fn<(tab: string, id?: string) => void>(); const host=document.createElement('div'); document.body.appendChild(host); const root=createRoot(host);
 try {
  await act(async()=>root.render(createElement(DatabaseHealth, { onNavigate:navigate })));
  expect(health).toHaveBeenCalledTimes(1);
  const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('.database-status__action-buttons button'));
  expect(buttons).toHaveLength(3);
  expect(buttons.every(button => !!button.querySelector('svg'))).toBe(true);
  await act(async()=>buttons[0].click());
  expect(navigate).toHaveBeenCalledWith('database', 'backup');
  expect(health).toHaveBeenCalledTimes(1);
  const checkbox=host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  expect(checkbox.checked).toBe(false);
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  await act(async()=>checkbox.click());
  expect(checkbox.checked).toBe(true);
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000); });
  expect(health).toHaveBeenCalledTimes(2);
  await act(async()=>checkbox.click());
  await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000); });
  expect(health).toHaveBeenCalledTimes(2);
 } finally { await act(async()=>root.unmount()); host.remove(); vi.useRealTimers(); }
});

it('keeps migration stop available during copy and cutover disabled in overflow', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 vi.spyOn(api, 'dbMigrateStatus').mockResolvedValue({ data: { enabled: true, primary: 'source', source: [], target: [] } });
 let finish!: (result: any) => void;
 const copy = vi.spyOn(api, 'dbMigrateCopy').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
 const cutover = vi.spyOn(api, 'dbMigrateCutover');
 const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
 try {
  await act(async () => root.render(createElement(DbMigrationPanel)));
  expect(host.querySelectorAll('.db-mig-actions > button')).toHaveLength(3);
  expect([...host.querySelectorAll('.db-mig-actions > button')].every(button => button.querySelector('svg'))).toBe(true);
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('.db-mig-actions > button')].find(button => button.textContent === 'Copier les données')!.click());
  expect(copy).toHaveBeenCalledOnce();
  const stop = [...host.querySelectorAll<HTMLButtonElement>('.db-mig-actions > button')].find(button => button.textContent === 'Arrêter')!;
  expect(stop.disabled).toBe(false);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions de migration"]')!.click());
  const item = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
  expect(item.textContent).toContain('Basculer définitivement'); expect(item.disabled).toBe(true);
  await act(async () => { stop.click(); finish({ data: { cursor: { next: 1 }, copied: {}, done: [], remainingBudget: 1 } }); });
  expect(host.textContent).toContain('Copie interrompue.');
  expect(copy).toHaveBeenCalledOnce(); expect(cutover).not.toHaveBeenCalled();
  expect(host.querySelectorAll('.db-mig-actions > button')).toHaveLength(3);
 } finally { await act(async () => root.unmount()); host.remove(); }
});
