// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { api } from '../api';
import AgentKnowledgePanel from '../components/settings/AgentKnowledgePanel';

it('shows inactive rules and explains overflow so administrators can recover chat', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
  const rules=Array.from({length:41},(_,i)=>({id:i+1,rule:`rule ${i+1}`,active:1,created_at:'now'}));
  const get=vi.spyOn(api,'getAgentKnowledge').mockResolvedValue({data:{isAdmin:true,memory:[],context:'',guardrails:[...rules,{id:42,rule:'inactive',active:0,created_at:'now'}],guardrailsTruncated:true,docs:[],tools:[]}});
  const set=vi.spyOn(api,'setAgentGuardrailActive').mockResolvedValue({success:true});
  const host=document.createElement('div');document.body.appendChild(host);const root=createRoot(host);
  try {
    await act(async()=>root.render(createElement(AgentKnowledgePanel)));
    expect(host.textContent).toContain('plus de 40 règles actives');expect(host.textContent).toContain('200 premières règles');
    const inactive=host.querySelector<HTMLInputElement>('input[aria-label="Activer la règle inactive"]')!;expect(inactive.checked).toBe(false);
    const active=host.querySelector<HTMLInputElement>('input[aria-label="Activer la règle rule 1"]')!;
    await act(async()=>active.click());expect(set).toHaveBeenCalledWith(1,false);expect(get).toHaveBeenCalledTimes(2);
  } finally {await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();}
});
