// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import AgentDataExport from '../components/settings/AgentDataExport';
import { api } from '../api';
import * as archive from '../lib/agentDataArchive';

beforeEach(() => { localStorage.setItem('stock_auth_token','test-session');localStorage.setItem('stock_auth_user','alice');history.replaceState({},'', '/settings?tab=agent'); });
it('requests email verification, then only shows a sent status after successful link dispatch', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div');document.body.appendChild(host);const root=createRoot(host);
 const request=vi.spyOn(api,'requestAgentDataEmail').mockResolvedValue({data:{verificationSent:true}});
 const confirm=vi.spyOn(api,'confirmAgentDataEmail').mockResolvedValue({data:{linkSent:true}});
 try {
  await act(async()=>root.render(createElement(AgentDataExport)));
  expect(host.querySelector('select')).toBeNull();
  await act(async()=>host.querySelector<HTMLButtonElement>('button')!.click());
  expect(request).toHaveBeenCalledWith('');
  expect(host.textContent).not.toContain('Le lien a été accepté');
  const input=host.querySelector<HTMLInputElement>('#agent-data-code')!;
  await act(async()=>{ const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!;setter.call(input,'12345678');input.dispatchEvent(new Event('input',{bubbles:true})); });
  await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Vérifier et envoyer le lien')!.click());
  expect(confirm).toHaveBeenCalledWith('12345678'); expect(host.textContent).toContain('Le lien a été accepté');
 } finally {await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();}
});
it('requires explicit confirmation before redeeming, and drops links after a session change', async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 history.replaceState({},'',`/settings?tab=agent#agent-export=${'a'.repeat(64)}`);
 const host=document.createElement('div');document.body.appendChild(host);const root=createRoot(host);
 const redeem=vi.spyOn(api,'redeemAgentDataLink').mockResolvedValue({data:{authorized:true}});
 vi.spyOn(archive,'buildAgentDataArchive').mockResolvedValue({bytes:new Uint8Array([1]),omitted:0,conversations:1});
 const download=vi.spyOn(archive,'downloadAgentDataArchive').mockImplementation(()=>{});
 const click=async(text:string)=>act(async()=>[...document.querySelectorAll('button')].find(b=>b.textContent===text)!.click());
 try {
  await act(async()=>root.render(createElement(AgentDataExport)));
  expect(window.location.hash).toBe(''); await click('Télécharger mes données (ZIP)');
  expect(document.body.textContent).toContain('sans connexion');expect(redeem).not.toHaveBeenCalled();
  await click('Annuler'); expect(redeem).not.toHaveBeenCalled();
  await click('Télécharger mes données (ZIP)'); await click('Télécharger le ZIP');
  expect(redeem).toHaveBeenCalledWith('a'.repeat(64));expect(download).toHaveBeenCalledOnce();
 } finally {await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();}
});
it('does not claim a link was sent on failure',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div');document.body.appendChild(host);const root=createRoot(host);
 vi.spyOn(api,'requestAgentDataEmail').mockRejectedValue(Error('Messagerie indisponible'));
 try {await act(async()=>root.render(createElement(AgentDataExport)));await act(async()=>host.querySelector<HTMLButtonElement>('button')!.click());expect(host.textContent).toContain('Messagerie indisponible');expect(host.textContent).not.toContain('Le lien a été accepté');}
 finally {await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();}
});
