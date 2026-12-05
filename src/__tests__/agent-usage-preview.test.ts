// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AgentUsagePreview from '../components/AgentUsagePreview';
import { api } from '../api';
import { sumUsagePreview, validateUsagePreview } from '../lib/agentUsagePreview';

const a={day:'2026-10-20',model:'model-a',calls:1,inputTokens:10,outputTokens:5,cachedTokens:null,cachedUnknownCalls:1};
const b={day:'2026-10-20',model:'model-b',calls:1,inputTokens:30,outputTokens:10,cachedTokens:4,cachedUnknownCalls:0};
const quota={dailyUsed:55,dailyReserved:100,weeklyUsed:80,weeklyReserved:100,dailyResetsAt:'2026-10-21T00:00:00Z',weeklyResetsAt:'2026-10-26T00:00:00Z'};
let host:HTMLDivElement,root:Root;
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;localStorage.setItem('stock_auth_token','one');host=document.createElement('div');document.body.appendChild(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();localStorage.clear();vi.restoreAllMocks();});
it('preserves unknown cached metrics and fails on duplicate or overflow data',()=>{
 expect(sumUsagePreview([a,b],()=> 'all')[0]).toEqual({key:'all',calls:2,inputTokens:40,outputTokens:15,cachedTokens:4,cachedUnknownCalls:1});
 expect(()=>validateUsagePreview([a,a],false)).toThrow();
 expect(()=>validateUsagePreview([{...a,cachedTokens:0}],false)).toThrow();
 expect(()=>sumUsagePreview([{...a,inputTokens:Number.MAX_SAFE_INTEGER},b],()=> 'all')).toThrow();
});
it('renders measured personal, overall, user and model breakdowns with unknown-cache disclosure',async()=>{
 vi.spyOn(api,'getAgentQuotaPreview').mockResolvedValue({data:{userId:7,status:quota,usage:[a,b]}});
 vi.spyOn(api,'getAgentAdminUsagePreview').mockResolvedValue({data:{usage:[{...a,account:'user:7'},{...b,account:'owner'}]}});
 await act(async()=>root.render(createElement(AgentUsagePreview,{isAdmin:true})));
 expect(host.textContent).toContain('55 utilisés + 100 réservés');expect(host.textContent).toContain('Au moins 4');expect(host.textContent).toContain('1 appel(s) sans donnée');
 expect(host.textContent).toContain('Par compte');expect(host.textContent).toContain('user:7');expect(host.textContent).toContain('Par modèle');expect(host.querySelectorAll('meter').length).toBeGreaterThan(0);
});
it('does not show stale results after a session change and reports failures',async()=>{
 let resolve!:(x:any)=>void;
 vi.spyOn(api,'getAgentQuotaPreview').mockReturnValueOnce(new Promise(r=>{resolve=r;})).mockRejectedValueOnce(Error('offline'));
 const adminSpy=vi.spyOn(api,'getAgentAdminUsagePreview');
 await act(async()=>root.render(createElement(AgentUsagePreview,{isAdmin:false})));
 await act(async()=>{localStorage.setItem('stock_auth_token','two');window.dispatchEvent(new Event('storage'));});
 await act(async()=>resolve({data:{userId:7,status:quota,usage:[a]}}));
 expect(host.textContent).toContain('Consommation personnelle indisponible');expect(host.textContent).not.toContain('model-a');expect(adminSpy).not.toHaveBeenCalled();
});
