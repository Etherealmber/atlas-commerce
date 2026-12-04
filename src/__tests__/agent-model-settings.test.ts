// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import AgentModelSettings from '../components/settings/AgentModelSettings';
import { api } from '../api';

it('shows separate model settings, warns about missing models and saves an explicit selection', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
 const selections = { agent: 'qwen/qwen3.8-27b', identity: 'qwen/qwen3.8-27b', invoice: 'qwen/qwen3.8-27b' };
 const get = vi.spyOn(api, 'getAgentModels').mockResolvedValue({ data: { selections, checked_at: '2026-10-20T12:00:00Z', models: [
   { id: 'qwen/qwen3.8-27b', agent: true, vision: true, available: true },
   { id: 'openai/gpt-oss-20b', agent: true, vision: false, available: true },
   { id: 'openai/gpt-oss-120b', agent: true, vision: false, available: false },
 ] } });
 const save = vi.spyOn(api, 'saveAgentModels').mockImplementation(async body => ({ data: body, audit_recorded: true }));
 try {
  await act(async () => root.render(createElement(AgentModelSettings)));
  expect(host.querySelectorAll('select')).toHaveLength(3);
  expect(host.querySelector('#model-identity')?.textContent).not.toContain('gpt-oss');
  expect(host.querySelector('#model-agent')?.textContent).not.toContain('openai/gpt-oss-120b');
  const select = host.querySelector('#model-agent') as unknown as HTMLSelectElement;
  await act(async () => { select.value = 'openai/gpt-oss-20b'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  const button = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Enregistrer'))!;
  await act(async () => button.click());
  expect(save).toHaveBeenCalledWith({ ...selections, agent: 'openai/gpt-oss-20b' });
 } finally { await act(async () => root.unmount()); host.remove(); get.mockRestore(); save.mockRestore(); }
});
