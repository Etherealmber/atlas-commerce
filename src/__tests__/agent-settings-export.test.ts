// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import AgentDataExport from '../components/settings/AgentDataExport';
import { api } from '../api';
import * as exporter from '../lib/agentConversationExport';
import * as auth from '../auth';
import * as zip from '../lib/agentConversationZip';

beforeEach(() => { localStorage.setItem('stock_auth_token', 'test-session'); localStorage.setItem('stock_auth_user', 'alice'); });

it('loads only on request and downloads the selected saved text, not other account data', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const list = vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 't1', title: 'Premier' }, { id: 't2', title: 'Deuxième' }], meta: { storage: 'supabase' } } as any);
  const get = vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Question' }, { role: 'assistant', text: 'Réponse' }] }, meta: { storage: 'supabase', version: '3' } });
  const download = vi.spyOn(exporter, 'downloadAgentConversation').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    expect(list).not.toHaveBeenCalled(); expect(host.textContent).toContain('pas une exportation complète');
    await act(async () => host.querySelector('button')!.click());
    expect(list).toHaveBeenCalledOnce();
    const select = host.querySelector('select')! as unknown as HTMLInputElement;
    await act(async () => { select.value = 't2'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Télécharger le texte')!.click());
    expect(get).toHaveBeenCalledWith('t2');
    expect(download).toHaveBeenCalledWith([{ role: 'user', text: 'Question' }, { role: 'assistant', text: 'Réponse' }]);
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('refuses a download after the active session changes', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const user = vi.spyOn(auth, 'getUsername').mockReturnValue('alice');
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 't1', title: 'Private' }], meta: { storage: 'supabase' } } as any);
  const get = vi.spyOn(api, 'getAgentThread'); const download = vi.spyOn(exporter, 'downloadAgentConversation').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    user.mockReturnValue('bob');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Télécharger le texte')!.click());
    expect(get).not.toHaveBeenCalled(); expect(download).not.toHaveBeenCalled(); expect(host.textContent).toContain('session a changé');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('downloads the bounded recent server texts together only after all reads succeed', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 'one', title: 'Premier' }, { id: 'two', title: 'Deuxième' }], meta: { storage: 'supabase' } } as any);
  const get = vi.spyOn(api, 'getAgentThread').mockImplementation(async id => ({ data: { messages: [{ role: 'user', text: id }] }, meta: { storage: 'supabase', version: '1' } }));
  const download = vi.spyOn(exporter, 'downloadRecentAgentConversations').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('textes récents'))!.click());
    expect(get.mock.calls.map(c => c[0])).toEqual(['one', 'two']);
    expect(download).toHaveBeenCalledWith([{ title: 'Premier', messages: [{ role: 'user', text: 'one' }] }, { title: 'Deuxième', messages: [{ role: 'user', text: 'two' }] }]);
    expect(host.textContent).toContain('pas une sauvegarde complète');
    get.mockReset().mockResolvedValueOnce({ data: { messages: [{ role: 'user', text: 'one' }] }, meta: { storage: 'supabase', version: '1' } } as any).mockRejectedValueOnce(new Error('offline'));
    download.mockClear();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('textes récents'))!.click());
    expect(download).not.toHaveBeenCalled(); expect(host.textContent).toContain('offline');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('does not finish a recent-text export after a session changes mid-read', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const user = vi.spyOn(auth, 'getUsername').mockReturnValue('alice');
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 'one', title: 'Private' }, { id: 'two', title: 'Private' }], meta: { storage: 'supabase' } } as any);
  let resolve!: (value: any) => void;
  const get = vi.spyOn(api, 'getAgentThread').mockImplementation(() => new Promise(r => { resolve = r; }));
  const download = vi.spyOn(exporter, 'downloadRecentAgentConversations').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent?.includes('textes récents'))!.click(); });
    user.mockReturnValue('bob');
    await act(async () => resolve({ data: { messages: [{ role: 'user', text: 'secret' }] }, meta: { storage: 'supabase', version: '1' } }));
    expect(get).toHaveBeenCalledOnce(); expect(download).not.toHaveBeenCalled(); expect(host.textContent).toContain('session a changé');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('aborts a multi-conversation export if storage mode changes', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 't', title: 'Test' }], meta: { storage: 'supabase' } } as any);
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Question' }] }, meta: { storage: 'supabase-preview', version: '1' } } as any);
  const download = vi.spyOn(exporter, 'downloadRecentAgentConversations').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('textes récents'))!.click());
    expect(download).not.toHaveBeenCalled(); expect(host.textContent).toContain('mode de stockage a changé');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('hides export selection and blocks late responses when the account switches away and back', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const user = vi.spyOn(auth, 'getUsername').mockReturnValue('alice');
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 't1', title: 'Alice private' }], meta: { storage: 'supabase' } } as any);
  let finish!: (value: any) => void;
  vi.spyOn(api, 'getAgentThread').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const download = vi.spyOn(exporter, 'downloadAgentConversation').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Télécharger le texte')!.click());
    await act(async () => { user.mockReturnValue('bob'); window.dispatchEvent(new Event('storage')); });
    user.mockReturnValue('alice');
    await act(async () => finish({ data: { messages: [{ role: 'user', text: 'Private' }] }, meta: { storage: 'supabase', version: '1' } }));
    expect(host.textContent).not.toContain('Alice private'); expect(download).not.toHaveBeenCalled();
    expect(host.textContent).toContain('session a changé');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('does not offer legacy image download for Supabase conversations', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 't', title: 'Supabase' }], meta: { storage: 'supabase' } } as any);
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    expect([...host.querySelectorAll('button')].some(b => b.textContent?.includes('texte et images enregistrées'))).toBe(false);
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('exports preview images only after every authenticated read and stable snapshot', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const id = 'a'.repeat(32);
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 't1', title: 'Preview' }], meta: { storage: 'supabase-preview' } } as any);
  const messages = [{ role: 'user', text: 'Photo', image_refs: [id] }];
  const get = vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages }, meta: { storage: 'supabase-preview', version: 'rev:1' } } as any);
  const image = vi.spyOn(api, 'getAgentPreviewImage').mockResolvedValue({ data: { data_url: 'data:image/png;base64,aGVsbG8=' } });
  const download = vi.spyOn(exporter, 'downloadPreviewAgentImageExport').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    const action = () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('images enregistrées'))!;
    await act(async () => action().click());
    expect(get).toHaveBeenCalledTimes(3); expect(image).toHaveBeenCalledWith('t1', id);
    expect(download).toHaveBeenCalledWith({ messages, images: [{ id, data_url: 'data:image/png;base64,aGVsbG8=' }] });
    expect(host.textContent).toContain('gardez-la privée');
    download.mockClear(); image.mockRejectedValueOnce(new Error('offline'));
    await act(async () => action().click()); expect(download).not.toHaveBeenCalled(); expect(host.textContent).toContain('offline');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});


it('requires a session before loading exports', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.removeItem('stock_auth_token');
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const list = vi.spyOn(api, 'listAgentThreads');
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    expect(list).not.toHaveBeenCalled(); expect(host.textContent).toContain('Connectez-vous');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('asks before fetching or downloading the ZIP and cancels on session change', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 't', title: 'Saved' }], meta: { storage: 'supabase' } } as any);
  const get = vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [{ role: 'user', text: 'private' }] }, meta: { storage: 'supabase', version: '1' } } as any);
  const download = vi.spyOn(zip, 'downloadAgentConversationZip').mockImplementation(() => {});
  const click = async (text: string) => act(async () => [...document.querySelectorAll('button')].find(b => b.textContent === text)!.click());
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await click('Charger les conversations récentes'); await click('Télécharger la conversation (ZIP)');
    expect(document.body.textContent).toContain('sans connexion'); expect(get).not.toHaveBeenCalled();
    await click('Annuler'); expect(download).not.toHaveBeenCalled();
    await click('Télécharger la conversation (ZIP)'); await click('Télécharger le ZIP');
    expect(download).toHaveBeenCalledOnce();
    download.mockClear(); await click('Télécharger la conversation (ZIP)');
    localStorage.removeItem('stock_auth_token');
    await click('Télécharger le ZIP'); expect(download).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});
