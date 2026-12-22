// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AtlasAgent from '../components/AtlasAgent';
import { api } from '../api';
import { agentScopedActiveThreadKey, agentScopedCacheKey } from '../lib/agentCacheScope';
const activeKey = (user = 'admin') => agentScopedActiveThreadKey(window.location.origin, user);
const scoped = (kind: 'messages' | 'pending' | 'threads', id = '') => agentScopedCacheKey(kind, 'supabase-preview', window.location.origin, 'admin', id);

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); sessionStorage.clear();
  sessionStorage.setItem('atlas_agent_open', '1');
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(api, 'assistStatus').mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase-preview', image_api: 'experimental' } } } as any);
  vi.spyOn(api, 'getAgentPreferences').mockResolvedValue({ data: { effort: 'Normal', reasoning: true, showReasoning: true, memory: true, webSearch: false } });
  vi.spyOn(api, 'setAgentPreferences').mockImplementation(async preferences => ({ data: preferences }));
  vi.spyOn(api, 'getAgentPolicy').mockResolvedValue({ data: null } as any);
  vi.spyOn(api, 'getAgentPermissions').mockResolvedValue({ data: { mode: 'full' } } as any);
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: null } as any);
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [] } as any);
  vi.spyOn(api, 'putAgentThread').mockResolvedValue({ data: null } as any);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); sessionStorage.clear(); vi.restoreAllMocks(); });
const render = () => act(async () => root.render(createElement(MemoryRouter, null, createElement(AtlasAgent))));
const click = (selector: string) => act(async () => { const button = host.querySelector<HTMLButtonElement>(selector); expect(button).not.toBeNull(); button!.click(); });

it('shows the welcome workspace and opens the conversation picker', async () => {
  await render();
  expect(host.textContent).toContain('Comment puis-je vous aider');
  expect(host.textContent).toContain('Surveiller le stock');
  await click('[aria-label="Historique des conversations"]');
  expect(host.querySelector('[aria-label="Rechercher une conversation"]')).not.toBeNull();
  expect(host.textContent).toContain('Aucune conversation trouvée');
  expect(host.querySelector('.atlas-agent-panel--expanded')).toBeNull();
  await click('[aria-label="Agrandir le panneau"]');
  expect(host.querySelector('[aria-label="Conversations Atlas Agent"]')).not.toBeNull();
  expect(localStorage.getItem('atlas_agent_expanded')).toBe('1');
  await click('[aria-label="Réduire le panneau"]');
  expect(host.querySelector('.atlas-agent-panel--expanded')).toBeNull();
  expect(localStorage.getItem('atlas_agent_expanded')).toBe('0');
});

it('switches existing conversations without carrying messages into a new conversation', async () => {
  localStorage.setItem('atlas_agent_threads_v1:admin', JSON.stringify([{ id: 'thread-a', title: 'Premier échange', updated: 10 }, { id: 'thread-b', title: 'Autre échange', updated: 5 }]));
  localStorage.setItem(activeKey(), 'thread-a');
  localStorage.setItem('atlas_agent_msgs_v1:admin:thread-a', JSON.stringify([{ role: 'user', text: 'Question A' }, { role: 'assistant', text: 'Réponse A' }]));
  localStorage.setItem('atlas_agent_msgs_v1:admin:thread-b', JSON.stringify([{ role: 'user', text: 'Question B' }, { role: 'assistant', text: 'Réponse B' }]));
  vi.mocked(api.getAgentThread).mockImplementation(async (id: string) => ({ data: { title: id, messages: JSON.parse(localStorage.getItem(`atlas_agent_msgs_v1:admin:${id}`) || '[]') }, meta: { version: id } } as any));
  await render(); expect(host.textContent).toContain('Réponse A');
  await click('[aria-label="Historique des conversations"]');
  const option = [...host.querySelectorAll<HTMLButtonElement>('.atlas-agent-history-choice')].find((el) => el.textContent?.includes('Autre échange'))!;
  await act(async () => option.click());
  expect(host.textContent).toContain('Réponse B'); expect(host.textContent).not.toContain('Réponse A');
  await click('[aria-label="Nouvelle conversation"]');
  expect(host.textContent).not.toContain('Réponse B'); expect(host.textContent).toContain('Comment puis-je vous aider');
  expect(JSON.parse(localStorage.getItem('atlas_agent_msgs_v1:admin:thread-b')!)[1].text).toBe('Réponse B');
});

it('shows streamed tokens while waiting, then replaces them with the authoritative reply', async () => {
  let finish!: (result: any) => void;
  let emit!: (event: string, data: any) => void;
  vi.spyOn(api, 'assistChat').mockImplementation((_prompt: any, options: any) => {
    emit = options.onAgentEvent;
    return new Promise((resolve) => { finish = resolve; });
  });
  await render();
  const suggestion = [...host.querySelectorAll<HTMLButtonElement>('.atlas-agent-welcome-cards button')][0];
  await act(async () => suggestion.click());
  await act(async () => emit('token', { t: 'Réponse partielle' }));
  expect(host.textContent).toContain('Réponse partielle');
  expect(host.querySelector('.atlas-agent-thinking-row')).toBeNull();
  expect(Object.keys(localStorage).filter((key) => key.startsWith('atlas_agent_msgs_v1:')).every((key) => !localStorage.getItem(key)?.includes('Réponse partielle'))).toBe(true);
  await act(async () => finish({ data: { reply: 'Réponse complète', tool_trace: [] } }));
  expect(host.textContent).toContain('Réponse complète');
  expect(host.textContent).not.toContain('Réponse partielle');
});

it('shows clarification questions naturally instead of leaking JSON while streaming', async () => {
  let finish!: (result: any) => void;
  let emit!: (event: string, data: any) => void;
  vi.spyOn(api, 'assistChat').mockImplementation((_prompt: any, options: any) => {
    emit = options.onAgentEvent;
    return new Promise(resolve => { finish = resolve; });
  });
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!.click());
  await act(async () => emit('token', { t: '{"question":"Quelle page ?' }));
  expect(host.textContent).not.toContain('{"question"');
  await act(async () => finish({ data: { reply: '{"question":"Quelle page ?","options":["Factures","Devis"]}', tool_trace: [] } }));
  expect(host.querySelector('.agent-clarification legend')?.textContent).toBe('Quelle page ?');
  expect(host.textContent).not.toContain('{"question"');
});

it('shows the real completed tool steps above the answer and lets them expand', async () => {
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Voici le stock.', tool_trace: [{ name: 'list_low_stock', ok: true }, { name: 'search_products', ok: false }] } } as any);
  await render();
  const suggestion = host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!;
  await act(async () => suggestion.click());
  const activity = host.querySelector<HTMLDetailsElement>('.atlas-agent-saved-progress')!;
  expect(activity.open).toBe(false);
  expect(activity.querySelectorAll('.atlas-agent-tools-list li')).toHaveLength(2);
  const bubble = activity.closest('.atlas-agent-msg')!.querySelector('.atlas-agent-bubble')!;
  expect(activity.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await act(async () => activity.querySelector('summary')!.click());
  expect(host.textContent).toContain('Consulter les stocks bas');
  expect(host.textContent).toContain('Échec');
});

it('reads the remote conversation without overwriting it on mount', async () => {
  localStorage.setItem(activeKey(), 'remote-thread');
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { title: 'R2', messages: [{ role: 'user', text: 'Question R2' }, { role: 'assistant', text: 'Réponse R2', tools: [{ name: 'search_products', ok: true }] }] }, meta: { version: 'r2-v1' } } as any);
  await render();
  expect(host.textContent).toContain('Réponse R2');
  expect(host.querySelector('.atlas-agent-saved-progress')).not.toBeNull();
  expect(api.putAgentThread).not.toHaveBeenCalled();
});

it('saves a completed reply with the R2 version and shows a failure instead of claiming success', async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [] }, meta: { version: null } } as any);
    vi.mocked(api.putAgentThread).mockRejectedValue(new Error('storage failed'));
    vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse R2', tool_trace: [] } } as any);
    await render();
    const suggestion = host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!;
    await act(async () => suggestion.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(550); });
    expect(api.putAgentThread).toHaveBeenCalledOnce();
    expect(vi.mocked(api.putAgentThread).mock.calls[0][1]).toMatchObject({ expected_version: null, messages: expect.arrayContaining([expect.objectContaining({ text: 'Réponse R2' })]) });
    expect(host.textContent).toContain('R2 indisponible');
    expect(Object.keys(localStorage).some(key => key.startsWith('atlas_agent_pending_v1:admin:'))).toBe(true);
  } finally { vi.useRealTimers(); }
});

it('preserves a local edit when another device has changed the R2 version', async () => {
  localStorage.setItem(activeKey(), 'conflict');
  localStorage.setItem('atlas_agent_msgs_v1:admin:conflict', JSON.stringify([{ role: 'user', text: 'Mon édition locale' }]));
  localStorage.setItem('atlas_agent_pending_v1:admin:conflict', JSON.stringify({ known: true, version: 'old' }));
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { title: 'Remote', messages: [{ role: 'user', text: 'Autre appareil' }] }, meta: { version: 'new' } } as any);
  await render();
  expect(host.textContent).toContain('Mon édition locale');
  expect(host.textContent).toContain('modifiée ailleurs');
  expect(host.textContent).toContain('Enregistrer une copie');
  expect(api.putAgentThread).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem('atlas_agent_pending_v1:admin:conflict')!).version).toBe('old');
});

it('saves to R2 then restores the answer on a fresh browser cache', async () => {
  vi.useFakeTimers();
  try {
    let stored: any = null;
    vi.mocked(api.getAgentThread).mockImplementation(async () => stored ? { data: stored.messagesData, meta: { version: stored.version } } as any : { data: { messages: [] }, meta: { version: null } } as any);
    vi.mocked(api.putAgentThread).mockImplementation(async (_id, body) => {
      stored = { messagesData: { title: body.title, messages: body.messages }, version: 'r2-version' };
      return { data: { id: _id, storage: 'r2', version: stored.version } };
    });
    vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse sauvegardée', tool_trace: [{ name: 'list_low_stock', ok: true }] } } as any);
    await render();
    await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(550); });
    expect(stored.messagesData.messages.some((m: any) => m.text === 'Réponse sauvegardée')).toBe(true);
    expect(Object.keys(localStorage).some(key => key.startsWith('atlas_agent_pending_v1:admin:'))).toBe(false);
    const id = localStorage.getItem(activeKey())!;
    await act(async () => root.unmount());
    localStorage.clear(); localStorage.setItem(activeKey(), id);
    root = createRoot(host);
    await render();
    expect(host.textContent).toContain('Réponse sauvegardée');
    expect(host.querySelector('.atlas-agent-saved-progress')).not.toBeNull();
  } finally { vi.useRealTimers(); }
});


it('shows a shimmer only while an empty conversation hydrates from R2', async () => {
  let resolve!: (value: any) => void;
  vi.mocked(api.getAgentThread).mockReturnValue(new Promise(r => { resolve = r; }));
  await render();
  expect(host.querySelector('.atlas-agent-shimmer-bubble--user')).not.toBeNull();
  expect(host.textContent).not.toContain('Comment puis-je vous aider');
  expect(api.putAgentThread).not.toHaveBeenCalled();
  await act(async () => resolve({ data: { messages: [{ role: 'user', text: 'Question R2' }, { role: 'assistant', text: 'Réponse R2' }] }, meta: { version: 'v1' } }));
  expect(host.querySelector('.atlas-agent-shimmer-bubble--user')).toBeNull();
  expect(host.textContent).toContain('Réponse R2');
  expect(api.putAgentThread).not.toHaveBeenCalled();
});

it('renders one header title and immediately deletes the selected R2 thread after confirmation', async () => {
  localStorage.setItem('atlas_agent_threads_v1:admin', JSON.stringify([{ id: 'thread-a', title: 'Factures impayées', updated: 10 }]));
  localStorage.setItem(activeKey(), 'thread-a');
  vi.mocked(api.getAgentThread).mockImplementation(async id => id === 'thread-a' ? { data: { title: 'Factures impayées', messages: [{ role: 'user', text: 'Factures impayées' }] }, meta: { version: 'v1' } } as any : { data: { messages: [] }, meta: { version: null } } as any);
  const remove = vi.spyOn(api, 'deleteAgentThread').mockResolvedValue({ success: true } as any);
  await render();
  await click('[aria-label="Agrandir le panneau"]');
  expect(host.querySelectorAll('.atlas-agent-header-title strong')).toHaveLength(1);
  const del = host.querySelector<HTMLButtonElement>('.atlas-agent-workspace-sidebar [aria-label="Supprimer Factures impayées"]')!;
  expect(del).not.toBeNull();
  await act(async () => del.click());
  expect(remove).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLButtonElement>('.ac-confirm-ok')!.click());
  expect(remove).toHaveBeenCalledWith('thread-a');
  expect(host.querySelector('.atlas-agent-workspace-sidebar [aria-label="Supprimer Factures impayées"]')).toBeNull();
  expect(localStorage.getItem('atlas_agent_msgs_v1:admin:thread-a')).toBeNull();
});

it('keeps the conversation when deletion fails or is cancelled', async () => {
  localStorage.setItem('atlas_agent_threads_v1:admin', JSON.stringify([{ id: 'thread-a', title: 'Factures', updated: 10 }]));
  const remove = vi.spyOn(api, 'deleteAgentThread').mockRejectedValue(new Error('offline'));
  await render();
  await click('[aria-label="Agrandir le panneau"]');
  const del = host.querySelector<HTMLButtonElement>('.atlas-agent-workspace-sidebar [aria-label="Supprimer Factures"]')!;
  await act(async () => del.click()); expect(remove).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLButtonElement>('.ac-confirm-cancel')!.click());
  expect(remove).not.toHaveBeenCalled();
  await act(async () => del.click());
  await act(async () => document.querySelector<HTMLButtonElement>('.ac-confirm-ok')!.click());
  expect(remove).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('Suppression impossible');
  expect(host.querySelector('.atlas-agent-workspace-sidebar [aria-label="Supprimer Factures"]')).not.toBeNull();
});

it('restores the previously selected expanded state on remount', async () => {
  localStorage.setItem('atlas_agent_expanded', '1');
  await render();
  expect(host.querySelector('.atlas-agent-panel--expanded')).not.toBeNull();
});

it('places the agent name inside the answer, and keeps the user name accessible without a visible label', async () => {
  localStorage.setItem(activeKey(), 'labels');
  localStorage.setItem('atlas_agent_msgs_v1:admin:labels', JSON.stringify([{ role: 'user', text: 'Bonjour' }, { role: 'assistant', text: 'Bienvenue' }]));
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Bonjour' }, { role: 'assistant', text: 'Bienvenue' }] }, meta: { version: 'v1' } } as any);
  await render();
  expect(host.querySelector('.atlas-agent-msg.assistant .atlas-agent-bubble .atlas-agent-msg-label')?.textContent).toBe('Atlas Agent');
  expect(host.querySelector('.atlas-agent-msg.user .atlas-agent-bubble .sr-only')?.textContent).toBe('Vous');
});

it('shows a dismissible mascot hint and opens the agent when it is selected', async () => {
  vi.useFakeTimers();
  try {
    sessionStorage.setItem('atlas_agent_open', '0');
    await render();
    expect(host.querySelector('.atlas-agent-fab .ph-mascot')).not.toBeNull();
    expect(host.querySelector('.atlas-agent-mascot-hint')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(host.querySelector('.atlas-agent-mascot-hint')).not.toBeNull();
    await click('.atlas-agent-hint-open');
    expect(host.querySelector('.atlas-agent-panel.open')).not.toBeNull();
    expect(host.querySelector('.atlas-agent-mascot-hint')).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('hides the validation menu and ignores a legacy automatic preference', async () => {
  localStorage.setItem('atlas_agent_exec_mode', 'auto');
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Voici le stock.', tool_trace: [] } } as any);
  await render();
  expect(host.querySelector('.atlas-agent-approval-mode')).toBeNull();
  expect(host.textContent).not.toContain('Modification automatique');
  const suggestion = host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!;
  await act(async () => suggestion.click());
  expect(vi.mocked(api.assistChat).mock.calls[0][1]).toMatchObject({ exec_mode: 'ask' });
});

it('shows real expandable activity without a redundant generic invoice shortcut, including in saved history', async () => {
  localStorage.setItem('atlas_agent_threads_v1:admin', JSON.stringify([{ id: 'thread-a', title: 'Factures impayées', updated: 10 }]));
  localStorage.setItem(activeKey(), 'thread-a');
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { title: 'Factures impayées', messages: [{ role: 'assistant', text: 'Aucune facture impayée.', tools: [{ name: 'list_unpaid_invoices', ok: true, data: [] }], sources: [{ label: 'Factures', href: '/invoices' }] }] }, meta: { version: 'v1' } } as any);
  await render();
  expect(host.querySelector('.atlas-agent-source')).toBeNull();
  const toggle = host.querySelector<HTMLDetailsElement>('.atlas-agent-saved-progress')!;
  expect(toggle.open).toBe(false);
  await act(async () => toggle.querySelector('summary')!.click());
  expect(toggle.open).toBe(true);
  expect(host.querySelector('.atlas-agent-tools-list')?.textContent).toContain('Consulter les factures impayées');
  expect(host.querySelector('.atlas-agent-result-card')?.textContent).toContain('0 résultat');
  expect(host.querySelector('.atlas-agent-result-link')?.getAttribute('href')).toBe('/invoices');
});

it('does not resurrect a deleted conversation when an older history request finishes', async () => {
  localStorage.setItem(activeKey(), 'stale');
  let finishList!: (value: any) => void;
  vi.mocked(api.listAgentThreads).mockReturnValue(new Promise(resolve => { finishList = resolve; }));
  vi.mocked(api.getAgentThread).mockImplementation(async id => id === 'stale' ? { data: { title: 'À supprimer', messages: [{ role: 'user', text: 'Question' }] }, meta: { version: '1' } } as any : { data: { messages: [] }, meta: { version: null } } as any);
  vi.spyOn(api, 'deleteAgentThread').mockResolvedValue({ success: true });
  await render();
  await click('[aria-label="Agrandir le panneau"]');
  await click('[aria-label="Supprimer À supprimer"]');
  await act(async () => document.querySelector<HTMLButtonElement>('.ac-confirm-ok')!.click());
  await act(async () => finishList({ data: [{ id: 'stale', title: 'À supprimer', message_count: 1, updated_at: '2026-01-01' }] }));
  expect(host.querySelector('[aria-label="Supprimer À supprimer"]')).toBeNull();
  expect(localStorage.getItem('atlas_agent_threads_v1:admin')).not.toContain('stale');
});

it('does not expose legacy history while storage mode is unknown', async () => {
  localStorage.setItem(activeKey(), 'stale');
  localStorage.setItem('atlas_agent_threads_v1:admin', JSON.stringify([{ id: 'stale', title: 'Legacy secret', updated: 10 }]));
  localStorage.setItem('atlas_agent_msgs_v1:admin:stale', JSON.stringify([{ role: 'user', text: 'Old private text' }]));
  let finishList!: (value: any) => void;
  let finishThread!: (value: any) => void;
  vi.mocked(api.listAgentThreads).mockReturnValue(new Promise(resolve => { finishList = resolve; }));
  vi.mocked(api.getAgentThread).mockReturnValue(new Promise(resolve => { finishThread = resolve; }));
  await render();
  await click('[aria-label="Agrandir le panneau"]');
  expect(host.textContent).not.toContain('Legacy secret');
  expect(host.textContent).not.toContain('Old private text');
  await act(async () => { finishList({ data: [], meta: { storage: 'supabase' } }); finishThread({ data: { messages: [] }, meta: { storage: 'supabase', version: null } }); });
  expect(host.textContent).not.toContain('Legacy secret');
  expect(host.textContent).not.toContain('Old private text');
  expect(localStorage.getItem('atlas_agent_msgs_v1:admin:stale')).toContain('Old private text');
});

it('does not expose legacy history when storage discovery fails', async () => {
  localStorage.setItem(activeKey(), 'stale');
  localStorage.setItem('atlas_agent_threads_v1:admin', JSON.stringify([{ id: 'stale', title: 'Legacy secret', updated: 10 }]));
  localStorage.setItem('atlas_agent_msgs_v1:admin:stale', JSON.stringify([{ role: 'user', text: 'Old private text' }]));
  vi.mocked(api.listAgentThreads).mockRejectedValue(new Error('offline'));
  vi.mocked(api.getAgentThread).mockRejectedValue(new Error('offline'));
  await render();
  await click('[aria-label="Agrandir le panneau"]');
  expect(host.textContent).not.toContain('Legacy secret');
  expect(host.textContent).not.toContain('Old private text');
  expect(localStorage.getItem('atlas_agent_msgs_v1:admin:stale')).toContain('Old private text');
});

it('does not hide a thread when deletion lacks a success acknowledgement', async () => {
  localStorage.setItem('atlas_agent_threads_v1:admin', JSON.stringify([{ id: 'thread-a', title: 'Test', updated: 10 }]));
  vi.spyOn(api, 'deleteAgentThread').mockResolvedValue({} as any);
  await render();
  await click('[aria-label="Agrandir le panneau"]');
  await click('[aria-label="Supprimer Test"]');
  await act(async () => document.querySelector<HTMLButtonElement>('.ac-confirm-ok')!.click());
  expect(host.querySelector('[aria-label="Supprimer Test"]')).not.toBeNull();
  expect(host.textContent).toContain('Suppression impossible');
});

it('creates a versioned preview snapshot before the first model request', async () => {
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { title: 'Sans titre', messages: [] }, meta: { version: null, empty: true, storage: 'supabase-preview' } } as any);
  let acknowledge!: (value: any) => void;
  vi.mocked(api.putAgentThread).mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve; }));
  const chat = vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Bonjour', tool_trace: [] } } as any);
  await render();
  const suggestion = [...host.querySelectorAll<HTMLButtonElement>('.atlas-agent-welcome-cards button')][0];
  await act(async () => suggestion.click());
  expect(api.putAgentThread).toHaveBeenCalledWith(expect.any(String), { title: 'Sans titre', messages: [], expected_version: null });
  expect(chat).not.toHaveBeenCalled();
  await act(async () => acknowledge({ data: { storage: 'supabase-preview', version: '1' } }));
  expect(chat).toHaveBeenCalledOnce();
});

it('does not call the model when first snapshot creation conflicts', async () => {
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [] }, meta: { version: null, empty: true, storage: 'supabase-preview' } } as any);
  vi.mocked(api.putAgentThread).mockRejectedValueOnce(Object.assign(new Error('conflict'), { code: 'AGENT_THREAD_CONFLICT' }));
  const chat = vi.spyOn(api, 'assistChat');
  await render();
  const suggestion = [...host.querySelectorAll<HTMLButtonElement>('.atlas-agent-welcome-cards button')][0];
  await act(async () => suggestion.click());
  expect(chat).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Conversation modifiée ailleurs');
});

it('does not merge or republish legacy R2 caches into an empty Supabase preview', async () => {
  vi.useFakeTimers();
  try {
    localStorage.setItem(activeKey(), 'old-thread');
    localStorage.setItem('atlas_agent_threads_v1:admin', JSON.stringify([{ id: 'old-thread', title: 'Legacy secret', updated: 10 }]));
    localStorage.setItem('atlas_agent_msgs_v1:admin:old-thread', JSON.stringify([{ role: 'user', text: 'Old local conversation' }]));
    localStorage.setItem('atlas_agent_pending_v1:admin:old-thread', JSON.stringify({ known: true, version: null }));
    vi.mocked(api.getAgentThread).mockResolvedValue({ data: { title: 'Sans titre', messages: [] }, meta: { version: null, storage: 'supabase-preview', empty: true } } as any);
    vi.mocked(api.listAgentThreads).mockResolvedValue({ data: [], meta: { storage: 'supabase-preview' } } as any);
    await render();
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(host.textContent).not.toContain('Old local conversation');
    expect(api.putAgentThread).not.toHaveBeenCalled();
    await click('[aria-label="Historique des conversations"]');
    expect(host.textContent).not.toContain('Legacy secret');
    expect(localStorage.getItem('atlas_agent_msgs_v1:admin:old-thread')).toContain('Old local conversation');
  } finally { vi.useRealTimers(); }
});

it('persists new preview replies in a separate local namespace', async () => {
  vi.useFakeTimers();
  try {
    localStorage.setItem(activeKey(), 'old-thread');
    localStorage.setItem('atlas_agent_msgs_v1:admin:old-thread', JSON.stringify([{ role: 'user', text: 'Do not import' }]));
    vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [] }, meta: { version: null, storage: 'supabase-preview', empty: true } } as any);
    vi.mocked(api.listAgentThreads).mockResolvedValue({ data: [], meta: { storage: 'supabase-preview' } } as any);
    vi.mocked(api.putAgentThread).mockImplementation(async (_id, body) => ({ data: { id: _id, storage: 'supabase-preview', version: body.expected_version === null ? '1' : '2' } }));
    vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Fresh reply', tool_trace: [] } } as any);
    await render();
    await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(550); });
    const writes = vi.mocked(api.putAgentThread).mock.calls;
    expect(writes.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(writes)).not.toContain('Do not import');
    expect(writes[writes.length - 1][1].expected_version).toBe('1');
    expect(localStorage.getItem('atlas_agent_msgs_v1:admin:old-thread')).toContain('Do not import');
    expect(localStorage.getItem(scoped('messages', 'old-thread'))).toContain('Fresh reply');
  } finally { vi.useRealTimers(); }
});

it('hides Agent on settings, about and whats-new without losing the conversation or dock state', async () => {
  const { useNavigate } = await import('react-router-dom');
  function Navigation() {
    const navigate = useNavigate();
    return createElement('div', null, ...['/settings', '/settings/profile', '/about', '/whats-new', '/dashboard'].map(path => createElement('button', { key: path, onClick: () => navigate(path) }, path)));
  }
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { title: 'Discussion', messages: [{ role: 'user', text: 'Question' }, { role: 'assistant', text: 'Réponse persistante' }] }, meta: { version: 'v1' } } as any);
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/dashboard'] }, createElement(Navigation), createElement(AtlasAgent))));
  expect(host.textContent).toContain('Réponse persistante');
  for (const path of ['/settings', '/settings/profile', '/about', '/whats-new']) {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === path)!.click());
    expect(host.querySelector('.atlas-agent-panel')).toBeNull();
    expect(host.textContent).not.toContain('Réponse persistante');
    expect(document.documentElement.classList.contains('atlas-agent-docked')).toBe(false);
  }
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '/dashboard')!.click());
  expect(host.querySelector('.atlas-agent-panel.open')).not.toBeNull();
  expect(host.textContent).toContain('Réponse persistante');
  expect(document.documentElement.classList.contains('atlas-agent-docked')).toBe(true);
});

it('does not call the model when a first-turn acknowledgement changes storage mode', async () => {
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [] }, meta: { version: null, empty: true, storage: 'supabase-preview' } } as any);
  vi.mocked(api.putAgentThread).mockResolvedValue({ data: { storage: 'supabase', version: '1' } } as any);
  const chat = vi.spyOn(api, 'assistChat');
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!.click());
  expect(chat).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Supabase indisponible');
  expect(host.textContent).not.toContain('R2 indisponible');
});

it('retains pending edits when a save acknowledges a different storage mode', async () => {
  vi.useFakeTimers();
  try {
    localStorage.setItem(activeKey(), 'same-thread');
    vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Bonjour' }] }, meta: { version: '1', storage: 'supabase-preview' } } as any);
    vi.mocked(api.putAgentThread).mockResolvedValue({ data: { storage: 'supabase', version: '2' } } as any);
    vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse', tool_trace: [] } } as any);
    await render();
    const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Encore'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Envoyer"]')!.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(550); });
    expect(api.putAgentThread).toHaveBeenCalled();
    expect(localStorage.getItem(scoped('pending', 'same-thread'))).not.toBeNull();
    expect(host.textContent).toContain('Supabase indisponible');
  } finally { vi.useRealTimers(); }
});

it.each([
  { data: { messages: [] }, meta: { storage: 'unknown', version: null } },
  { data: { messages: [] }, meta: { storage: 'supabase' } },
  { data: { messages: [] }, meta: { storage: 'supabase', version: 12 } },
  { data: {}, meta: { storage: 'supabase', version: null } },
])('does not hydrate from an invalid storage capability or version: %#', async (result) => {
  localStorage.setItem(activeKey(), 'stale');
  localStorage.setItem('atlas_agent_msgs_v1:admin:stale', JSON.stringify([{ role: 'user', text: 'Legacy private' }]));
  vi.mocked(api.getAgentThread).mockResolvedValue(result as any);
  await render();
  expect(host.textContent).not.toContain('Legacy private');
  expect(host.textContent).toContain('Serveur indisponible');
  expect(api.putAgentThread).not.toHaveBeenCalled();
});

it('does not send or replace a legacy cache when storage discovery fails', async () => {
  localStorage.setItem(activeKey(), 'offline');
  const key = 'atlas_agent_msgs_v1:admin:offline'; const cached = JSON.stringify([{ role: 'user', text: 'Ancien texte privé' }]);
  localStorage.setItem(key, cached); vi.mocked(api.getAgentThread).mockRejectedValue(new Error('offline'));
  const chat = vi.spyOn(api, 'assistChat');
  await render();
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Nouvelle question'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Envoyer"]')!.click());
  expect(chat).not.toHaveBeenCalled(); expect(api.putAgentThread).not.toHaveBeenCalled(); expect(localStorage.getItem(key)).toBe(cached);
});

it('does not treat identical Supabase snapshots as proof of an interrupted local write', async () => {
  const id = 'uncertain'; const messages = [{ role: 'user', text: 'Question identique' }];
  localStorage.setItem(activeKey(), id);
  localStorage.setItem(scoped('messages', id), JSON.stringify(messages));
  const key = scoped('pending', id);
  localStorage.setItem(key, JSON.stringify({ known: true, version: '1' }));
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { title: 'Question', messages }, meta: { storage: 'supabase-preview', version: '2' } } as any);
  await render();
  expect(host.textContent).toContain('modifiée ailleurs');
  expect(localStorage.getItem(key)).not.toBeNull(); expect(api.putAgentThread).not.toHaveBeenCalled();
});

it.each([
  ['corrupt marker', '{broken', JSON.stringify([{ role: 'user', text: 'Texte local à préserver' }])],
  ['invalid marker', JSON.stringify({ known: 'yes', version: '1' }), JSON.stringify([{ role: 'user', text: 'Texte local à préserver' }])],
  ['missing local snapshot', JSON.stringify({ known: true, version: '1' }), null],
])('blocks writes and preserves recovery data with %s', async (_label, marker, snapshot) => {
  const id = 'recovery-thread';
  const key = scoped('pending', id);
  const cache = scoped('messages', id);
  localStorage.setItem(activeKey(), id);
  localStorage.setItem(key, marker);
  if (snapshot !== null) localStorage.setItem(cache, snapshot);
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Données serveur' }] }, meta: { storage: 'supabase-preview', version: '1' } } as any);
  const chat = vi.spyOn(api, 'assistChat');
  await render();
  expect(host.textContent).toContain('Sauvegarde locale incomplète, illisible');
  expect(localStorage.getItem(key)).toBe(marker);
  expect(localStorage.getItem(cache)).toBe(snapshot);
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Ne pas envoyer'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Envoyer"]')!.click());
  expect(chat).not.toHaveBeenCalled(); expect(api.putAgentThread).not.toHaveBeenCalled();
  expect(localStorage.getItem(key)).toBe(marker); expect(localStorage.getItem(cache)).toBe(snapshot);
});

it('does not restore an old unscoped attachment draft belonging to an unknown account', async () => {
  const key = 'atlas-agent-attach-draft-v256';
  const oldDraft = JSON.stringify([{ name: 'confidential.txt', type: 'text/plain', data_url: 'data:text/plain;base64,c2VjcmV0', text_excerpt: 'secret' }]);
  localStorage.setItem(key, oldDraft);
  await render();
  expect(host.textContent).not.toContain('confidential.txt');
  expect(localStorage.getItem(key)).toBe(oldDraft);
});

it('updates preview thread metadata without overwriting the legacy history index', async () => {
  const legacy = JSON.stringify([{ id: 'legacy-thread', title: 'Ancienne discussion', updated: 1 }]);
  localStorage.setItem('atlas_agent_threads_v1:admin', legacy);
  localStorage.setItem(activeKey(), 'preview-thread');
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Bonjour' }] }, meta: { version: '1', storage: 'supabase-preview' } } as any);
  vi.mocked(api.listAgentThreads).mockResolvedValue({ data: [], meta: { storage: 'supabase-preview' } } as any);
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Salut', tool_trace: [] } } as any);
  await render();
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Nouvelle question'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Envoyer"]')!.click());
  expect(localStorage.getItem('atlas_agent_threads_v1:admin')).toBe(legacy);
  expect(localStorage.getItem(scoped('threads'))).toContain('preview-thread');
});

it('keeps an interrupted streamed answer visible but out of persisted conversation and blocks another send', async () => {
  let fail!: (error: Error) => void; let emit!: (event: string, data: any) => void;
  const chat = vi.spyOn(api, 'assistChat').mockImplementation((_prompt: any, options: any) => {
    emit = options.onAgentEvent;
    return new Promise((_resolve, reject) => { fail = reject; });
  });
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!.click());
  await act(async () => emit('token', { t: 'Réponse incomplète à conserver' }));
  await act(async () => fail(new Error('stream interrupted')));
  expect(host.textContent).toContain('Réponse incomplète à conserver');
  expect(host.textContent).toContain('Réponse partielle non confirmée');
  expect(Object.keys(localStorage).filter(k => k.startsWith('atlas_agent_msgs_v1:')).every(k => !localStorage.getItem(k)?.includes('Réponse incomplète à conserver'))).toBe(true);
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Ne pas envoyer'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Envoyer"]')!.click());
  expect(chat).toHaveBeenCalledOnce(); expect(input.value).toBe('Ne pas envoyer');
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Abandonner la réponse partielle')!.click());
  expect(host.textContent).not.toContain('Réponse incomplète à conserver');
});

it('does not call the model or clear input when Supabase has a conflicting local snapshot', async () => {
  const id = 'blocked-thread';
  localStorage.setItem(activeKey(), id);
  localStorage.setItem(scoped('messages', id), JSON.stringify([{ role: 'user', text: 'Local' }]));
  localStorage.setItem(scoped('pending', id), JSON.stringify({ known: true, version: '1' }));
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Remote' }] }, meta: { storage: 'supabase-preview', version: '2' } } as any);
  const chat = vi.spyOn(api, 'assistChat');
  await render();
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Ne pas envoyer'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Envoyer"]')!.click());
  expect(chat).not.toHaveBeenCalled(); expect(input.value).toBe('Ne pas envoyer'); expect(host.textContent).toContain('modifiée ailleurs');
});

it('preserves opaque Supabase versions through desktop first-turn creation and subsequent CAS', async () => {
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [] }, meta: { storage: 'supabase', version: null } } as any);
  const put = vi.mocked(api.putAgentThread);
  put.mockResolvedValueOnce({ data: { storage: 'supabase', version: 'revision:Ω/1' } } as any).mockResolvedValue({ data: { storage: 'supabase', version: 'revision:Ω/2' } } as any);
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse' } } as any);
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!.click());
  expect(put.mock.calls[0][1].expected_version).toBeNull();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
  expect(put.mock.calls[1][1].expected_version).toBe('revision:Ω/1');
});

it('ignores a late thread response after the token changes for the same username', async () => {
  localStorage.setItem('stock_auth_token', 'first');
  let resolve!: (result: any) => void;
  vi.mocked(api.getAgentThread).mockImplementation(() => new Promise(r => { resolve = r; }));
  await render();
  localStorage.setItem('stock_auth_token', 'second');
  await act(async () => resolve({ data: { title: 'Privé', messages: [{ role: 'user', text: 'Données de la première session' }] }, meta: { storage: 'supabase', version: 'v:1' } }));
  expect(host.textContent).not.toContain('Données de la première session');
  expect(Object.keys(localStorage).filter(k => k.startsWith('atlas_agent_msgs_v1:')).every(k => !localStorage.getItem(k)?.includes('Données de la première session'))).toBe(true);
});

it('ignores streamed events and a completed response after a same-user session change', async () => {
  localStorage.setItem('stock_auth_token', 'first');
  let emit!: (event: string, data: any) => void; let finish!: (result: any) => void;
  vi.spyOn(api, 'assistChat').mockImplementation((_prompt: any, options: any) => { emit = options.onAgentEvent; return new Promise(resolve => { finish = resolve; }); });
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!.click());
  localStorage.setItem('stock_auth_token', 'second');
  await act(async () => { emit('token', { t: 'Ancienne session' }); finish({ data: { reply: 'Réponse ancienne session' } }); });
  expect(host.textContent).not.toContain('Ancienne session');
  expect(host.textContent).not.toContain('Réponse ancienne session');
});

it('does not delete a selected conversation after the session changes before confirmation', async () => {
  localStorage.setItem('stock_auth_token', 'first');
  localStorage.setItem('atlas_agent_threads_v1:admin', JSON.stringify([{ id: 'thread-a', title: 'Factures', updated: 10 }]));
  localStorage.setItem(activeKey(), 'thread-a');
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { title: 'Factures', messages: [{ role: 'user', text: 'Factures' }] }, meta: { version: 'v1' } } as any);
  const remove = vi.spyOn(api, 'deleteAgentThread');
  await render(); await click('[aria-label="Agrandir le panneau"]');
  await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-workspace-sidebar [aria-label="Supprimer Factures"]')!.click());
  localStorage.setItem('stock_auth_token', 'second');
  await act(async () => document.querySelector<HTMLButtonElement>('.ac-confirm-ok')!.click());
  expect(remove).not.toHaveBeenCalled();
});

it('separates Supabase cache namespaces by exact username and API endpoint', () => {
  const key = (user: string, base: string) => agentScopedCacheKey('messages', 'supabase', base, user, 'thread');
  expect(key('a@b', 'https://one.example')).not.toBe(key('a_b', 'https://one.example'));
  expect(key('a@b', 'https://one.example')).not.toBe(key('a@b', 'https://two.example'));
  expect(key('a@b', 'https://one.example')).not.toContain('token');
});

it('preserves ambiguous old Supabase pending data without exposing or replaying it', async () => {
  const id = 'legacy-pending'; const marker = `atlas_agent_pending_v1:admin:supabase-preview:${id}`;
  const cache = `atlas_agent_msgs_v1:admin:supabase-preview:${id}`;
  localStorage.setItem(activeKey(), id);
  localStorage.setItem(marker, JSON.stringify({ known: true, version: '1' }));
  localStorage.setItem(cache, JSON.stringify([{ role: 'user', text: 'Ancienne réponse privée' }]));
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Serveur' }] }, meta: { storage: 'supabase-preview', version: '1' } } as any);
  const chat = vi.spyOn(api, 'assistChat');
  await render();
  expect(host.textContent).toContain('origine non vérifiable');
  expect(host.textContent).not.toContain('Ancienne réponse privée');
  expect(localStorage.getItem(cache)).toContain('Ancienne réponse privée');
  expect(localStorage.getItem(marker)).not.toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')?.click());
  expect(api.putAgentThread).not.toHaveBeenCalled(); expect(chat).not.toHaveBeenCalled();
});

it('does not display or publish a different exact account’s Supabase pending copy even when legacy usernames collide', async () => {
  const id = 'shared-id', base = window.location.origin;
  localStorage.setItem('stock_auth_user', 'a_b');
  localStorage.setItem(activeKey('a_b'), id);
  const other = agentScopedCacheKey('messages', 'supabase-preview', base, 'a@b', id);
  const pending = agentScopedCacheKey('pending', 'supabase-preview', base, 'a@b', id);
  const privateCopy = JSON.stringify([{ role: 'user', text: 'autre compte privé' }]);
  localStorage.setItem(other, privateCopy); localStorage.setItem(pending, JSON.stringify({ known: true, version: '1' }));
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [] }, meta: { storage: 'supabase-preview', version: null } } as any);
  await render();
  expect(host.textContent).not.toContain('autre compte privé');
  expect(localStorage.getItem(other)).toBe(privateCopy); expect(localStorage.getItem(pending)).not.toBeNull();
  expect(api.putAgentThread).not.toHaveBeenCalled();
});

it('starts with a new scoped active pointer without importing or deleting an ambiguous legacy pointer', async () => {
  localStorage.setItem('atlas_agent_active_thread:admin', 'old-private-id');
  localStorage.setItem('atlas_agent_active_thread', 'old-unscoped-id');
  await render();
  expect(vi.mocked(api.getAgentThread).mock.calls[0][0]).not.toBe('old-private-id');
  expect(vi.mocked(api.getAgentThread).mock.calls[0][0]).not.toBe('old-unscoped-id');
  expect(localStorage.getItem('atlas_agent_active_thread:admin')).toBe('old-private-id');
  expect(localStorage.getItem('atlas_agent_active_thread')).toBe('old-unscoped-id');
});

it('hides the previous conversation and confirmation controls when the account changes', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  localStorage.setItem(activeKey('alice'), 'alice-thread');
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { title: 'Privé', messages: [{ role: 'user', text: 'Conversation privée Alice' }] }, meta: { storage: 'supabase', version: '1' } } as any);
  await render(); expect(host.textContent).toContain('Conversation privée Alice');
  localStorage.setItem('stock_auth_user', 'bob');
  await act(async () => window.dispatchEvent(new Event('storage')));
  expect(host.textContent).not.toContain('Conversation privée Alice');
  expect(host.textContent).toContain('compte ou le serveur a changé');
  expect(host.querySelector('textarea')).toBeNull();
  expect(api.putAgentThread).not.toHaveBeenCalled();
});

it('does not hide the conversation for an unrelated profile refresh', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Conversation Alice' }] }, meta: { storage: 'supabase', version: '1' } } as any);
  await render();
  await act(async () => window.dispatchEvent(new Event('atlas-profile-changed')));
  expect(host.textContent).toContain('Conversation Alice');
  expect(host.textContent).not.toContain('compte ou le serveur a changé');
});

it('ignores late desktop hydration after an observed account change away and back', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  let resolve!: (result: any) => void;
  vi.mocked(api.getAgentThread).mockImplementation(() => new Promise(r => { resolve = r; }));
  await render();
  await act(async () => { localStorage.setItem('stock_auth_user', 'bob'); window.dispatchEvent(new Event('storage')); });
  localStorage.setItem('stock_auth_user', 'alice');
  await act(async () => resolve({ data: { title: 'Late private title', messages: [{ role: 'user', text: 'Late private history' }] }, meta: { storage: 'supabase', version: 'v1' } }));
  expect(host.textContent).toContain('ancienne conversation est masquée');
  expect(host.textContent).not.toContain('Late private history');
  expect(Object.values(localStorage).join(' ')).not.toContain('Late private history');
  expect(Object.values(localStorage).join(' ')).not.toContain('Late private title');
  expect(api.putAgentThread).not.toHaveBeenCalled();
});

it('ignores late desktop history listing after an observed account change away and back', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  let resolve!: (result: any) => void;
  vi.mocked(api.listAgentThreads).mockImplementation(() => new Promise(r => { resolve = r; }));
  await render();
  await act(async () => { localStorage.setItem('stock_auth_user', 'bob'); window.dispatchEvent(new Event('storage')); });
  localStorage.setItem('stock_auth_user', 'alice');
  await act(async () => resolve({ data: [{ id: 'late-thread', title: 'Late private title' }], meta: { storage: 'supabase' } }));
  expect(host.textContent).not.toContain('Late private title');
  expect(Object.values(localStorage).join(' ')).not.toContain('Late private title');
});

it('renders saved preview references without persisting decrypted image data or rewriting the snapshot', async () => {
  const id = 'a'.repeat(32), dataUrl = 'data:image/png;base64,aGVsbG8=';
  localStorage.setItem(activeKey(), 'image-thread');
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { title: 'Image', messages: [{ role: 'user', text: 'Photo', image_refs: [id] }] }, meta: { storage: 'supabase-preview', version: 'v1' } } as any);
  const image = vi.spyOn(api, 'getAgentPreviewImage').mockResolvedValue({ data: { data_url: dataUrl } });
  await render();
  expect(image).toHaveBeenCalledWith('image-thread', id);
  expect(host.querySelector<HTMLImageElement>('img[alt="Image enregistrée 1"]')?.getAttribute('src')).toBe(dataUrl);
  expect(Object.values(localStorage).some(value => String(value).includes(dataUrl))).toBe(false);
  expect(api.putAgentThread).not.toHaveBeenCalled();
});

it('hides failed preview images and does not fetch image references in production storage', async () => {
  const id = 'b'.repeat(32);
  localStorage.setItem(activeKey(), 'image-thread');
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Photo', image_refs: [id] }] }, meta: { storage: 'supabase-preview', version: 'v1' } } as any);
  const image = vi.spyOn(api, 'getAgentPreviewImage').mockRejectedValue(new Error('offline'));
  await render(); expect(host.textContent).toContain('Images enregistrées indisponibles.');
  await act(async () => root.unmount()); root = createRoot(host);
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Photo', image_refs: [id] }] }, meta: { storage: 'supabase', version: 'v1' } } as any);
  image.mockClear(); await render(); expect(image).not.toHaveBeenCalled();
});

it('does not display a delayed preview image after changing conversations', async () => {
  const id = 'c'.repeat(32); let finish!: (result: any) => void;
  localStorage.setItem(activeKey(), 'image-thread');
  vi.mocked(api.getAgentThread).mockImplementation(async (thread: string) => thread === 'image-thread'
    ? { data: { messages: [{ role: 'user', text: 'Photo', image_refs: [id] }] }, meta: { storage: 'supabase-preview', version: 'v1' } } as any
    : { data: { messages: [] }, meta: { storage: 'supabase-preview', version: null, empty: true } } as any);
  vi.spyOn(api, 'getAgentPreviewImage').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await render(); expect(finish).toBeTypeOf('function');
  await click('[aria-label="Nouvelle conversation"]');
  await act(async () => finish({ data: { data_url: 'data:image/png;base64,aGVsbG8=' } }));
  expect(host.querySelector('img[alt="Image enregistrée 1"]')).toBeNull();
});

it('uploads a desktop production image and saves only its opaque reference', async () => {
  vi.useFakeTimers();
  try {
    localStorage.setItem(activeKey(), 'production-image');
    vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', image_api: 'experimental' } } } as any);
    vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [] }, meta: { storage: 'supabase', version: 'v1', empty: false } } as any);
    vi.mocked(api.putAgentThread).mockResolvedValue({ data: { storage: 'supabase', version: 'v2' } } as any);
    const uploaded = vi.spyOn(api, 'uploadAgentPreviewImage').mockResolvedValue({ data: { id: 'a'.repeat(32) } });
    const chat = vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Image analysée', tool_trace: [] } } as any);
    vi.stubGlobal('FileReader', class {
      result = 'data:image/png;base64,aGVsbG8='; onload: (() => void) | null = null;
      readAsDataURL() { this.onload?.(); }
    });
    vi.stubGlobal('Image', class {
      naturalWidth = 1; naturalHeight = 1; onload: (() => void) | null = null;
      set src(_value: string) { this.onload?.(); }
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
    await render();
    const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['x'], 'photo.png', { type: 'image/png' })] });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(uploaded).toHaveBeenCalledWith('production-image', 'data:image/png;base64,aGVsbG8=');
    expect(chat).toHaveBeenCalledOnce();
    const saved = vi.mocked(api.putAgentThread).mock.calls.at(-1)?.[1];
    expect(saved?.messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'user', image_refs: ['a'.repeat(32)] })]));
    expect(JSON.stringify(saved)).not.toContain('data:image');
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});

it('scrolls only the conversation when replies arrive, never ancestor containers', async () => {
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse', tool_trace: [] } } as any);
  await render();
  const conversation = host.querySelector<HTMLElement>('.atlas-agent-body')!;
  Object.defineProperty(conversation, 'scrollHeight', { configurable: true, value: 1450 });
  (Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mockClear();
  await click('.atlas-agent-welcome-cards button');
  expect(conversation.scrollTop).toBe(1450);
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  expect(conversation.parentElement?.querySelector('.atlas-agent-foot')).not.toBeNull();
});

it('restores a scoped unsent text and image after remount, then clears them on logout', async () => {
  const { clearToken } = await import('../auth');
  localStorage.setItem('stock_auth_token', 'session-one'); localStorage.setItem('stock_auth_user', 'alice');
  localStorage.setItem(activeKey('alice'), 'draft-thread');
  vi.stubGlobal('FileReader', class { result = 'data:image/png;base64,aGVsbG8='; onload: (() => void) | null = null; readAsDataURL() { this.onload?.(); } });
  vi.stubGlobal('Image', class { naturalWidth = 1; naturalHeight = 1; onload: (() => void) | null = null; set src(_value: string) { this.onload?.(); } });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
  await render();
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Texte privé'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['x'], 'photo.png', { type: 'image/png' })] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  await act(async () => root.unmount()); root = createRoot(host);
  await render();
  expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Texte privé');
  expect(host.querySelector('[aria-label="Retirer photo.png"]')).not.toBeNull();
  expect(Object.values(localStorage).join(' ')).not.toContain('data:image/png');
  clearToken();
  expect(Object.keys(sessionStorage).some(key => key.startsWith('atlas-agent-composer-v1:'))).toBe(false);
  vi.unstubAllGlobals();
});

it('adds a quoted reply to the composer and sends it as context', async () => {
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [{ role: 'assistant', text: 'Voici les factures.' }] }, meta: { storage: 'supabase-preview', version: '1' } } as any);
  const chat = vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Voici le détail.' } } as any);
  await render();
  await click('[aria-label="Répondre à ce message"]');
  expect(host.querySelector('.atlas-agent-reply-preview')?.textContent).toContain('Voici les factures.');
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Explique'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await click('button.prompt-bar__send');
  expect(chat.mock.calls[0]?.[0]).toContain('Voici les factures.');
  expect(host.querySelector('.atlas-agent-msg.user .atlas-agent-reply-quote')?.textContent).toContain('Voici les factures.');
  expect(host.querySelector('.atlas-agent-reply-preview')).toBeNull();
});

it('retries a failed image turn with the same in-memory image rather than a text-only request', async () => {
  localStorage.setItem(activeKey(), 'retry-image');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase-preview', image_api: 'unavailable' } } } as any);
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [] }, meta: { storage: 'supabase-preview', version: 'v1' } } as any);
  vi.mocked(api.putAgentThread).mockResolvedValue({ data: { storage: 'supabase-preview', version: 'v2' } } as any);
  const chat = vi.spyOn(api, 'assistChat').mockRejectedValueOnce(new Error('Image invalide')).mockResolvedValueOnce({ data: { reply: 'Image analysée', tool_trace: [] } } as any);
  vi.stubGlobal('FileReader', class { result = 'data:image/png;base64,aGVsbG8='; onload: (() => void) | null = null; readAsDataURL() { this.onload?.(); } });
  vi.stubGlobal('Image', class { naturalWidth = 1; naturalHeight = 1; onload: (() => void) | null = null; set src(_value: string) { this.onload?.(); } });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
  await render();
  const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['x'], 'photo.png', { type: 'image/png' })] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  await click('.atlas-agent-welcome-cards button');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
  const more = host.querySelector<HTMLButtonElement>('.atlas-agent-msg-actions--assistant [aria-label="Plus d’actions sur la réponse"]');
  expect(more).not.toBeNull();
  await act(async () => more!.click());
  const retry = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === 'Réessayer');
  expect(retry).toBeDefined();
  await act(async () => retry!.click());
  expect(chat).toHaveBeenCalledTimes(2);
  expect(chat.mock.calls[1]?.[1]?.images).toEqual(['data:image/png;base64,aGVsbG8=']);
  vi.unstubAllGlobals();
});

it('bounds large browser-compressed images before sending and keeps them as a draft', async () => {
  vi.stubGlobal('FileReader', class { result = 'data:image/png;base64,' + 'A'.repeat(500_000); onload: (() => void) | null = null; readAsDataURL() { this.onload?.(); } });
  vi.stubGlobal('Image', class { naturalWidth = 1280; naturalHeight = 1000; onload: (() => void) | null = null; set src(_value: string) { this.onload?.(); } });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:large');
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as any);
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValueOnce('data:image/jpeg;base64,' + 'A'.repeat(1_400_000)).mockReturnValueOnce('data:image/jpeg;base64,YWJj');
  try {
    await render();
    const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['x'], 'grand.png', { type: 'image/png' })] });
    await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
    expect(encode).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[aria-label="Retirer grand.png"]')).not.toBeNull();
    const files = Object.keys(sessionStorage).find(key => key.startsWith('atlas-agent-composer-v1:') && key.endsWith(':files'));
    // Signed-in sessions persist the bounded data; anonymous sessions still retain it in memory.
    if (files) expect(sessionStorage.getItem(files)).toContain('data:image/jpeg;base64,YWJj');
  } finally { vi.unstubAllGlobals(); }
});

it('keeps reply-to-reply excerpts compact and jumps to the exact quoted message within the conversation', async () => {
  const long = 'Une réponse très longue '.repeat(40);
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [
    { role: 'user', text: 'Premier message' },
    { role: 'assistant', text: long, replyTo: { role: 'user', text: 'Premier message' } },
  ] }, meta: { storage: 'supabase-preview', version: '1' } } as any);
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Compris' } } as any);
  await render();
  const original = host.querySelector<HTMLElement>('[data-agent-message-index="1"]')!;
  await act(async () => original.querySelector<HTMLButtonElement>('[aria-label="Répondre à ce message"]')!.click());
  const preview = host.querySelector('.atlas-agent-reply-preview')!;
  expect(preview.textContent).toContain('Une réponse très longue');
  expect(preview.textContent!.length).toBeLessThan(130);
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Merci'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await click('button.prompt-bar__send');
  const quoted = host.querySelector<HTMLButtonElement>('.atlas-agent-msg.user .atlas-agent-reply-quote')!;
  expect(quoted.textContent!.length).toBeLessThan(110);
  expect(quoted.disabled).toBe(false);
  const container = host.querySelector<HTMLElement>('.atlas-agent-body')!;
  vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({top: 100} as DOMRect);
  vi.spyOn(original, 'getBoundingClientRect').mockReturnValue({top: 260} as DOMRect);
  container.scrollTop = 50;
  await act(async () => quoted.click());
  expect(container.scrollTop).toBe(198);
  expect(document.activeElement).toBe(original);
  expect(original.textContent).toContain('Premier message');
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  // Removing the cited message leaves an unavailable reference, not a jump to another message.
  await act(async () => original.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions sur la réponse"]')!.click());
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === 'Retirer')!.click());
  expect(host.querySelector<HTMLButtonElement>('.atlas-agent-msg.user .atlas-agent-reply-quote')!.disabled).toBe(true);
});

it('persists reply targets across a fresh conversation load', async () => {
  vi.useFakeTimers();
  try {
    let stored: any = null;
    vi.mocked(api.getAgentThread).mockImplementation(async () => stored ? { data: stored.messagesData, meta: { version: 'v2', storage: 'supabase-preview' } } as any : { data: { messages: [{ role: 'user', text: 'Ancien message' }] }, meta: { version: 'v1', storage: 'supabase-preview' } } as any);
    vi.mocked(api.putAgentThread).mockImplementation(async (id, body) => {
      stored = { messagesData: { title: body.title, messages: body.messages } };
      return { data: { id, storage: 'supabase-preview', version: 'v2' } } as any;
    });
    vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Bien reçu' } } as any);
    await render();
    await click('[aria-label="Répondre à ce message"]');
    const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Une réponse'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await click('button.prompt-bar__send');
    await act(async () => { await vi.advanceTimersByTimeAsync(550); });
    const messages = stored.messagesData.messages;
    expect(messages[1].replyTo.targetId).toBe(messages[0].messageId);
    const id = localStorage.getItem(activeKey())!;
    await act(async () => root.unmount());
    localStorage.clear(); localStorage.setItem(activeKey(), id);
    root = createRoot(host); await render();
    const quote = host.querySelector<HTMLButtonElement>('.atlas-agent-reply-quote')!;
    expect(quote.disabled).toBe(false);
    await act(async () => quote.click());
    expect(document.activeElement?.getAttribute('data-agent-message-index')).toBe('0');
  } finally { vi.useRealTimers(); }
});

it('ignores stale speech responses and stops playback when its message is removed', async () => {
  localStorage.setItem(activeKey(), 'speech-thread');
  const messages = [{ role: 'user', text: 'Hello' }, { role: 'assistant', text: 'The first answer is ready for you.' }, { role: 'assistant', text: 'The second answer is ready for you.' }];
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { title: 'Speech', messages }, meta: { version: '1' } } as any);
  vi.spyOn(api, 'getAgentSpeech').mockResolvedValue({ data: { voices: {}, max_chars: 200, french_available: false, french_mode: null, self_hosted_french: false, models: [] } });
  let resolveA!: (value: any) => void; let resolveB!: (value: any) => void;
  vi.spyOn(api, 'agentSpeech').mockImplementationOnce(() => new Promise(resolve => { resolveA = resolve; })).mockImplementationOnce(() => new Promise(resolve => { resolveB = resolve; }));
  const pause = vi.fn(); const play = vi.fn(async () => {}); const audio = vi.fn(function () { return { play, pause, onended: null, onerror: null }; });
  vi.stubGlobal('Audio', audio);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:speech');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    await render();
    const buttons = host.querySelectorAll<HTMLButtonElement>('[aria-label="Écouter la réponse"]');
    expect(buttons.length).toBe(2);
    await act(async () => buttons[0].click());
    await act(async () => buttons[1].click());
    const result = { data: { audio: 'AAAA', mime: 'audio/wav', chunks: 1, truncated: false, language: 'en', voice: 'autumn' } };
    await act(async () => resolveB(result));
    await act(async () => resolveA(result));
    expect(audio).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(1);
    const rows = host.querySelectorAll<HTMLElement>('.atlas-agent-msg.assistant');
    const removeResponse = async (row: HTMLElement) => {
      await act(async () => row.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions sur la réponse"]')!.click());
      await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === 'Retirer')!.click());
    };
    await removeResponse(rows[0]);
    expect(host.querySelector('[aria-label="Arrêter la lecture"]')).not.toBeNull();
    expect(pause).not.toHaveBeenCalled();
    await removeResponse(host.querySelector<HTMLElement>('.atlas-agent-msg.assistant')!);
    expect(pause).toHaveBeenCalledTimes(1);
  } finally { vi.unstubAllGlobals(); }
});

it('offers real memory and reasoning controls in the plus menu and sends the chosen settings', async () => {
  const chat = vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'OK', tool_trace: [] } } as any);
  await render();
  await click('[aria-label="Options et pièces jointes"]');
  const option = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('.atlas-agent-effort-option')].find(b => b.textContent?.includes(name))!;
  expect(option('Raisonnement').getAttribute('aria-pressed')).toBe('true');
  expect(option('Mémoire enregistrée').getAttribute('aria-pressed')).toBe('true');
  expect(option('Recherche web').disabled).toBe(true);
  expect(option('Recherche web').title).toContain('indisponible');
  expect(host.querySelector('.atlas-agent-effort-options details')).toBeNull();
  expect(host.querySelector('.atlas-agent-effort-options p')).toBeNull();
  expect(host.querySelectorAll('.atlas-agent-option-label svg')).toHaveLength(4);
  expect(host.querySelectorAll('.atlas-agent-option-check')).toHaveLength(3);
  expect(option('Afficher le raisonnement').getAttribute('aria-description')).toContain('non chiffré');
  const upload = [...host.querySelectorAll<HTMLButtonElement>('.prompt-bar__row')].find(button => button.textContent?.includes('Photos & fichiers'))!;
  expect(upload).toBeTruthy();
  expect(upload.querySelector('.prompt-bar__row-desc')).toBeNull();
  await act(async () => option('Raisonnement').click());
  await act(async () => option('Mémoire enregistrée').click());
  expect(option('Raisonnement').getAttribute('aria-pressed')).toBe('false');
  expect(option('Mémoire enregistrée').getAttribute('aria-pressed')).toBe('false');
  const suggestion = host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!;
  await act(async () => suggestion.click());
  expect(chat).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ reasoning_effort: 'none', use_memory: false }));
});

it('enables web search only when the server advertises a supported model', async () => {
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, model: 'openai/gpt-oss-20b', web_search: true, agent_history: { storage: 'supabase-preview', image_api: 'experimental' } } } as any);
  const chat = vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'OK', tool_trace: [] } } as any);
  await render();
  await click('[aria-label="Options et pièces jointes"]');
  const toggle = [...host.querySelectorAll<HTMLButtonElement>('.atlas-agent-effort-option')].find(b => b.textContent?.includes('Recherche web'))!;
  expect(toggle.disabled).toBe(false);
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  expect(document.querySelector('[role=alertdialog]')?.textContent).toContain('Évitez les données privées');
  await act(async () => (document.querySelector('.ac-confirm-cancel') as HTMLButtonElement).click());
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  await act(async () => toggle.click());
  await act(async () => (document.querySelector('.ac-confirm-ok') as HTMLButtonElement).click());
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
  await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!.click());
  expect(chat).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ web_search: true }));
});

it('enables provider reasoning by default and saves it only with a confirmed reply', async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [] }, meta: { storage: 'supabase-preview', version: 'v1' } } as any);
    vi.mocked(api.putAgentThread).mockResolvedValue({ data: { storage: 'supabase-preview', version: 'v2' } } as any);
    const chat = vi.spyOn(api, 'assistChat').mockImplementation(async (_prompt: any, options: any) => {
      options.onAgentEvent('reasoning', { text: 'PRIVATE_REASONING_TEST' });
      return { data: { reply: 'Confirmed answer', tool_trace: [] } } as any;
    });
    await render();
    await click('[aria-label="Options et pièces jointes"]');
    const toggle = [...host.querySelectorAll<HTMLButtonElement>('.atlas-agent-effort-option')].find(b => b.textContent?.includes('Afficher le raisonnement'))!;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!.click());
    expect(chat).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ include_reasoning: true }));
    expect(host.textContent).toContain('PRIVATE_REASONING_TEST');
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(JSON.stringify(vi.mocked(api.putAgentThread).mock.calls)).toContain('PRIVATE_REASONING_TEST');
    expect(JSON.stringify(localStorage)).toContain('PRIVATE_REASONING_TEST');
  } finally { vi.useRealTimers(); }
});

it('does not display or save reported reasoning when the answer fails', async () => {
  const chat = vi.spyOn(api, 'assistChat').mockImplementation(async (_prompt: any, options: any) => {
    options.onAgentEvent('reasoning', { text: 'PRIVATE_FAILED_REASONING_TEST' });
    options.onAgentEvent('token', { t: 'Unconfirmed fragment' });
    throw new Error('stream interrupted');
  });
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!.click());
  expect(chat).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('Unconfirmed fragment');
  expect(host.textContent).not.toContain('PRIVATE_FAILED_REASONING_TEST');
  expect(JSON.stringify(vi.mocked(api.putAgentThread).mock.calls)).not.toContain('PRIVATE_FAILED_REASONING_TEST');
});


it('restores saved provider reasoning in collapsed progress', async () => {
  vi.mocked(api.getAgentThread).mockResolvedValue({ data: { messages: [{ role: 'user', text: 'question' }, { role: 'assistant', text: 'answer', reasoning: 'saved model reasoning' }] }, meta: { version: 'v1' } } as any);
  await render();
  const progress = host.querySelector<HTMLDetailsElement>('.atlas-agent-saved-progress')!;
  expect(progress.open).toBe(false);
  expect(progress.textContent).toContain('saved model reasoning');
  await act(async () => progress.querySelector('summary')!.click());
  expect(progress.open).toBe(true);
});

it('shows live tool activity collapsed by default', async () => {
  let finish!: (value: any) => void;
  vi.spyOn(api, 'assistChat').mockImplementation((_prompt: any, options: any) => {
    options.onAgentEvent('tool_start', { name: 'web_search' });
    return new Promise(resolve => { finish = resolve; });
  });
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('.atlas-agent-welcome-cards button')!.click());
  const activity = host.querySelector<HTMLDetailsElement>('.atlas-agent-live-activity')!;
  expect(activity.open).toBe(false); expect(activity.querySelector('summary')?.textContent).toContain('1 étape');
  await act(async () => activity.querySelector('summary')!.click());
  expect(activity.open).toBe(true); expect(activity.textContent).toContain('Rechercher sur le web');
  await act(async () => finish({ data: { reply: 'done', tool_trace: [] } }));
});
