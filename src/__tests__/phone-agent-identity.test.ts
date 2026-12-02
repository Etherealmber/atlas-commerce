// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PhoneAgentIdentity from '../mobile/PhoneAgentIdentity';
import { api } from '../api';

let host: HTMLDivElement; let root: Root;
beforeEach(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); localStorage.setItem('stock_auth_token','one'); host=document.createElement('div'); document.body.appendChild(host); root=createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); localStorage.clear(); });
const policy = (userId: number | null) => ({data:{userId,blocked:false,isAdmin:false,dailyUsed:0,weeklyUsed:0,dailyLimit:40000,weeklyLimit:200000}});
it('shows the actual Atlas account ID and labels its origin', async () => {
  vi.spyOn(api,'getAgentPolicy').mockResolvedValue(policy(47));
  await act(async () => root.render(createElement(PhoneAgentIdentity)));
  expect(host.textContent).toContain('47'); expect(host.textContent).toContain('D1'); expect(host.textContent).toContain('pas un identifiant Supabase Auth');
});
it('shows unavailable for owner without a row or an API failure', async () => {
  const spy=vi.spyOn(api,'getAgentPolicy').mockResolvedValueOnce(policy(null)).mockRejectedValueOnce(new Error('offline'));
  await act(async () => root.render(createElement(PhoneAgentIdentity)));
  expect(host.textContent).toContain('Indisponible pour ce compte');
  await act(async () => window.dispatchEvent(new Event('atlas-profile-changed')));
  expect(spy).toHaveBeenCalledTimes(2); expect(host.textContent).toContain('Indisponible pour ce compte');
});
it('discards an earlier account response after an observed account change', async () => {
  let resolve!: (v: ReturnType<typeof policy>) => void;
  const spy=vi.spyOn(api,'getAgentPolicy').mockReturnValueOnce(new Promise(r => {resolve=r;})).mockResolvedValueOnce(policy(88));
  await act(async () => root.render(createElement(PhoneAgentIdentity)));
  await act(async () => { localStorage.setItem('stock_auth_token','two'); window.dispatchEvent(new Event('storage')); });
  expect(host.textContent).toContain('88');
  await act(async () => resolve(policy(47)));
  expect(host.textContent).toContain('88'); expect(host.textContent).not.toContain('47'); expect(spy).toHaveBeenCalledTimes(2);
});
it('shows the persisted owner UUID and distinguishes it from Supabase Auth', async () => {
  vi.spyOn(api, 'getAgentPolicy').mockResolvedValue({ data: { ...policy(null).data, isAdmin: true, ownerUid: '72e53114-c075-4ec9-9ad0-53b3e3138f7d' } });
  await act(async () => root.render(createElement(PhoneAgentIdentity)));
  expect(host.textContent).toContain('72e53114-c075-4ec9-9ad0-53b3e3138f7d');
  expect(host.textContent).toContain('pas un identifiant Supabase Auth');
});
