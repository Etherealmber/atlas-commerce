// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import AgentModelSettings from '../components/settings/AgentModelSettings';
import { api } from '../api';

it('shows separate model settings, warns about missing models and saves an explicit selection', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
 const selections = { agent: 'qwen/qwen3.8-27b', agent_vision: 'qwen/qwen3.8-27b', identity: 'qwen/qwen3.8-27b', invoice: 'qwen/qwen3.8-27b', description: 'qwen/qwen3.8-27b' };
 const get = vi.spyOn(api, 'getAgentModels').mockResolvedValue({ data: { selections, checked_at: '2026-10-20T12:00:00Z', models: [
   { id: 'qwen/qwen3.8-27b', agent: true, vision: true, available: true },
   { id: 'openai/gpt-oss-20b', agent: true, vision: false, available: true },
   { id: 'openai/gpt-oss-120b', agent: true, vision: false, available: false },
 ] } });
 const getSpeech = vi.spyOn(api, 'getAgentSpeech').mockResolvedValue({ data: {
   voices: { en: 'autumn' }, max_chars: 200, french_available: false, french_mode: null, self_hosted_french: false,
   models: [{ id: 'voice', language: 'en', label: 'English', voices: ['autumn'] }],
 } } as any);
 const save = vi.spyOn(api, 'saveAgentModels').mockImplementation(async body => ({ data: body, audit_recorded: true }));
 try {
  await act(async () => root.render(createElement(AgentModelSettings)));
  expect(host.querySelectorAll('select[id^="model-"]')).toHaveLength(5);
  expect(host.textContent).toContain('Groq limite chaque requête à 200 caractères');
  expect(host.textContent).toContain('Speechify reçoit au plus un bloc de 1 200 caractères');
  expect(host.textContent).toContain('quota quotidien protège le compte');
  expect(host.querySelector('#model-identity')?.textContent).not.toContain('gpt-oss');
  expect(host.querySelector('#model-agent')?.textContent).not.toContain('openai/gpt-oss-120b');
  expect(host.querySelector('#model-description')?.textContent).toContain('openai/gpt-oss-20b');
  const select = host.querySelector('#model-description') as unknown as HTMLSelectElement;
  await act(async () => { select.value = 'openai/gpt-oss-20b'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  const button = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Enregistrer les modèles'))!;
  await act(async () => button.click());
  expect(save).toHaveBeenCalledWith({ ...selections, description: 'openai/gpt-oss-20b' });
 } finally { await act(async () => root.unmount()); host.remove(); get.mockRestore(); getSpeech.mockRestore(); save.mockRestore(); }
});

it('saves voices even when model verification is unavailable', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
 const getModels = vi.spyOn(api, 'getAgentModels').mockRejectedValue(new Error('offline'));
 const getSpeech = vi.spyOn(api, 'getAgentSpeech').mockResolvedValue({ data: {
   voices: { en: 'autumn' }, max_chars: 200, french_available: false, french_mode: null, self_hosted_french: false,
   models: [{ id: 'voice', language: 'en', label: 'English', voices: ['autumn', 'troy'] }],
 } });
 const saveSpeech = vi.spyOn(api, 'saveAgentSpeech').mockImplementation(async voices => ({ data: voices, audit_recorded: true }));
 const saveModels = vi.spyOn(api, 'saveAgentModels');
 try {
  await act(async () => root.render(createElement(AgentModelSettings)));
  const select = host.querySelector('#speech-en') as unknown as HTMLSelectElement;
  await act(async () => { select.value = 'troy'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  const voiceButton = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Enregistrer les voix'))!;
  expect(voiceButton.disabled).toBe(false);
  await act(async () => voiceButton.click());
  expect(saveSpeech).toHaveBeenCalledWith({ en: 'troy' });
  expect(saveModels).not.toHaveBeenCalled();
 } finally { await act(async () => root.unmount()); host.remove(); getModels.mockRestore(); getSpeech.mockRestore(); saveSpeech.mockRestore(); saveModels.mockRestore(); }
});

it('shows voice loading until its request settles even after model loading finishes', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
 const selections = { agent: 'model', agent_vision: 'model', identity: 'model', invoice: 'model', description: 'model' };
 vi.spyOn(api, 'getAgentModels').mockResolvedValue({ data: {
   selections, checked_at: '2026-10-20T12:00:00Z', models: [{ id: 'model', agent: true, vision: true, available: true }],
 } } as any);
  let rejectSpeech!: (error: Error) => void;
  vi.spyOn(api, 'getAgentSpeech').mockImplementation(() => new Promise((_resolve, reject) => { rejectSpeech = reject; }));
 try {
  await act(async () => {
   root.render(createElement(AgentModelSettings));
   await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(host.querySelector('#model-agent')).not.toBeNull();
  expect(host.textContent).toContain('Chargement des réglages de voix…');
  expect(host.textContent).not.toContain('Réglages de voix indisponibles');

  await act(async () => {
   rejectSpeech(new Error('offline'));
   await Promise.resolve();
  });
  expect(host.textContent).toContain('Réglages de voix indisponibles');
  expect(host.textContent).not.toContain('Chargement des réglages de voix…');
 } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('tests the currently selected voice without saving it', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
 vi.spyOn(api, 'getAgentModels').mockRejectedValue(new Error('offline'));
 vi.spyOn(api, 'getAgentSpeech').mockResolvedValue({ data: { voices: { en: 'autumn' }, max_chars: 200, french_available: false, french_mode: null, self_hosted_french: false, models: [{ id: 'voice', language: 'en', label: 'English', voices: ['autumn', 'troy'] }] } });
 const test = vi.spyOn(api, 'agentSpeech').mockRejectedValue(Object.assign(new Error('unavailable'), { code: 'SPEECH_AUDIO_INVALID' }));
 const save = vi.spyOn(api, 'saveAgentSpeech');
 try {
  await act(async () => root.render(createElement(AgentModelSettings)));
  const select = host.querySelector('#speech-en') as unknown as HTMLSelectElement;
  await act(async () => { select.value = 'troy'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Tester la voix')!.click());
  expect(test).toHaveBeenCalledWith({ text: 'Hello, this is a sample of the Atlas Agent voice.', language: 'en', voice: 'troy' });
  expect(host.textContent).toContain('audio invalide'); expect(save).not.toHaveBeenCalled();
 } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});
