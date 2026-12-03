// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import DatabaseHealth from '../components/settings/DatabaseHealth';

afterEach(() => vi.restoreAllMocks());
it('shows bounded read-only D1, journal queue and Agent status without claiming writes are verified', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 vi.spyOn(api,'assistStatus').mockResolvedValue({data:{configured:true}});
 vi.spyOn(api,'getSystemHealth').mockResolvedValue({data:{d1:true}});
 vi.spyOn(api,'getJournalMode').mockResolvedValue({data:{mode:'supabase'}});
 vi.spyOn(api,'getJournalBufferStatus').mockResolvedValue({data:{pending_at_least:2,has_more:false,alarm_scheduled:true}});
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
