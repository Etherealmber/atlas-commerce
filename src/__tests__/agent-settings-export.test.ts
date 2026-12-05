// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import AgentDataExport from '../components/settings/AgentDataExport';
import { api } from '../api';
import * as exporter from '../lib/agentConversationZip';
import * as auth from '../auth';

it('creates an offline ZIP with escaped conversation and relative image paths', () => {
  const zip = exporter.buildAgentConversationZip([{ role: 'user', text: '<script>alert(1)</script>', images: ['data:image/png;base64,aGVsbG8='] }, { role: 'assistant', text: 'Bonjour' }]);
  const files = unzipSync(zip); const html = strFromU8(files['conversation.html']);
  expect(html).toContain('&lt;script&gt;'); expect(html).not.toContain('<script>');
  expect(html).toContain('src="images/image-1.png"'); expect(strFromU8(files['images/image-1.png'])).toBe('hello');
  expect(html).toContain('Bonjour');
});
it('loads a selected conversation and downloads a single ZIP', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 't1', title: 'Premier' }, { id: 't2', title: 'Deuxième' }] });
  const messages = [{ role: 'user' as const, text: 'Question' }];
  const get = vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages }, meta: { version: '3' } });
  const download = vi.spyOn(exporter, 'downloadAgentConversationZip').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    const select = host.querySelector('select')! as unknown as HTMLSelectElement;
    await act(async () => { select.value = 't2'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Télécharger la conversation (ZIP)')!.click());
    expect(get).toHaveBeenCalledWith('t2'); expect(download).toHaveBeenCalledWith(messages);
    expect(host.textContent).toContain('gardez-la privée'); expect(host.textContent).not.toContain('Télécharger le texte');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});
it('loads referenced images with snapshot checks and refuses a changed session', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const id = 'a'.repeat(32); const user = vi.spyOn(auth, 'getUsername').mockReturnValue('alice');
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 't1', title: 'Preview' }], meta: { storage: 'supabase' } } as any);
  const messages = [{ role: 'user', text: 'Photo', image_refs: [id] }];
  const get = vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages }, meta: { storage: 'supabase', version: 'rev:1' } } as any);
  vi.spyOn(api, 'getAgentPreviewImage').mockResolvedValue({ data: { data_url: 'data:image/png;base64,aGVsbG8=' } });
  const download = vi.spyOn(exporter, 'downloadAgentConversationZip').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    const action = () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('(ZIP)'))!;
    await act(async () => action().click());
    expect(get).toHaveBeenCalledTimes(3); expect(download).toHaveBeenCalledWith(messages, [{ id, data_url: 'data:image/png;base64,aGVsbG8=' }]);
    download.mockClear(); await act(async () => { user.mockReturnValue('bob'); window.dispatchEvent(new Event('storage')); });
    expect(host.textContent).toContain('session a changé'); expect(download).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('does not download if the saved snapshot changes during image retrieval', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const id = 'b'.repeat(32); const messages = [{ role: 'user', text: 'Photo', image_refs: [id] }];
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 't', title: 'T' }], meta: { storage: 'supabase' } } as any);
  const get = vi.spyOn(api, 'getAgentThread');
  get.mockResolvedValueOnce({ data: { messages }, meta: { storage: 'supabase', version: '1' } } as any)
    .mockResolvedValueOnce({ data: { messages }, meta: { storage: 'supabase', version: '1' } } as any)
    .mockResolvedValueOnce({ data: { messages }, meta: { storage: 'supabase', version: '2' } } as any)
    .mockResolvedValueOnce({ data: { messages }, meta: { storage: 'supabase', version: '2' } } as any);
  vi.spyOn(api, 'getAgentPreviewImage').mockResolvedValue({ data: { data_url: 'data:image/png;base64,aGVsbG8=' } });
  const download = vi.spyOn(exporter, 'downloadAgentConversationZip').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('(ZIP)'))!.click());
    expect(download).not.toHaveBeenCalled(); expect(host.textContent).toContain('conversation a changé');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('deduplicates repeated image references while preserving each appearance in HTML', () => {
  const id = 'a'.repeat(32); const messages = Array.from({ length: 25 }, () => ({ role: 'user' as const, text: 'Image', image_refs: [id] }));
  const files = unzipSync(exporter.buildAgentConversationZip(messages, [{ id, data_url: 'data:image/png;base64,aGVsbG8=' }]));
  expect(Object.keys(files)).toEqual(['images/image-1.png', 'viewer.js', 'conversation.html']);
  expect(strFromU8(files['conversation.html']).match(/src="images\/image-1.png"/g)).toHaveLength(25);
});

it.each(['supabase', 'supabase-preview'])('exports only text with a notice when image preparation fails (%s)', async storage => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const messages = [{ role: 'user', text: 'Photo', image_refs: ['c'.repeat(32)] }];
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 't', title: 'T' }], meta: { storage } } as any);
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages }, meta: { storage, version: '1' } } as any);
  vi.spyOn(api, 'getAgentPreviewImage').mockResolvedValue({ data: { data_url: 'invalid' } });
  const download = vi.spyOn(exporter, 'downloadAgentConversationZip').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('(ZIP)'))!.click());
    expect(download).toHaveBeenCalledWith([{ role: 'user', text: 'Photo' }], []);
    expect(host.textContent).toContain('uniquement le texte');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});

it('does not fall back to text if the session changes during image preparation', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  const user = vi.spyOn(auth, 'getUsername').mockReturnValue('alice');
  const messages = [{ role: 'user', text: 'Photo', image_refs: ['d'.repeat(32)] }];
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 't', title: 'T' }], meta: { storage: 'supabase' } } as any);
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages }, meta: { storage: 'supabase', version: '1' } } as any);
  vi.spyOn(api, 'getAgentPreviewImage').mockImplementation(async () => { user.mockReturnValue('bob'); throw new Error('unavailable'); });
  const download = vi.spyOn(exporter, 'downloadAgentConversationZip').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(AgentDataExport)));
    await act(async () => host.querySelector('button')!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('(ZIP)'))!.click());
    expect(download).not.toHaveBeenCalled(); expect(host.textContent).toContain('session a changé');
  } finally { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); }
});
