// @vitest-environment happy-dom
import { act, createElement, useCallback, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PhoneAgentMobile } from '../mobile/PhoneApp';
import { usePhoneTopBar } from '../mobile/usePhoneTopBar';
import { api } from '../api';

let host: HTMLDivElement; let root: Root;
beforeEach(() => { vi.spyOn(api, 'assistStatus').mockResolvedValue({ data: { configured: true } } as any); (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); localStorage.clear(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); vi.restoreAllMocks(); });

it('sends and resets a local Agent conversation without inventing extra controls', async () => {
  const chat = vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Stock disponible' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  expect(host.querySelector('[aria-label="Questions suggérées"]')).not.toBeNull();
  expect(host.textContent).toContain('fournisseur IA configuré');
  const input = host.querySelector<HTMLTextAreaElement>('.ph-agent-input')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Quel stock ?'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(chat).toHaveBeenCalledWith('Quel stock ?', expect.objectContaining({ task: 'mobile_field' }));
  expect(host.textContent).toContain('Stock disponible'); expect(host.textContent).toContain('Vous');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Nouvelle discussion"]')!.click());
  expect(host.textContent).not.toContain('Stock disponible'); expect(host.textContent).toContain('Quels articles sont en rupture');
});

it('collapses the Agent dock to a title on deliberate scroll and expands on tap', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const dock = host.querySelector<HTMLElement>('.ph-agent-dock')!;
  const messages = host.querySelector<HTMLDivElement>('.ph-agent-msgs')!;
  expect(dock.querySelector('[aria-label="Historique des discussions"]')).not.toBeNull();
  await act(async () => { messages.dataset.phoneProgrammaticScroll = 'true'; messages.scrollTop = 100; messages.dispatchEvent(new Event('scroll')); });
  expect(dock.classList.contains('is-collapsed')).toBe(false);
  await act(async () => { delete messages.dataset.phoneProgrammaticScroll; messages.scrollTop = 170; messages.dispatchEvent(new Event('scroll')); });
  const title = dock.querySelector<HTMLButtonElement>('.ph-agent-dock-expand')!;
  expect(title.textContent).toBe('Atlas Agent');
  expect(title.getAttribute('aria-expanded')).toBe('false');
  expect(dock.querySelector('[aria-label="Historique des discussions"]')).toBeNull();
  await act(async () => title.click());
  expect(dock.querySelector('[aria-label="Historique des discussions"]')).not.toBeNull();
  await act(async () => { messages.scrollTop = 250; messages.dispatchEvent(new Event('scroll')); });
  expect(dock.classList.contains('is-collapsed')).toBe(false);
  clock.mockReturnValue(10_500);
  await act(async () => { messages.scrollTop = 320; messages.dispatchEvent(new Event('scroll')); });
  expect(dock.classList.contains('is-collapsed')).toBe(true);
  await act(async () => { messages.scrollTop = 260; messages.dispatchEvent(new Event('scroll')); });
  expect(dock.classList.contains('is-collapsed')).toBe(false);
});

it('collapses on downward nested scroll, expands on upward scroll or tap, and resets on route change', async () => {
  const onCollapse = vi.fn();
  function View({ path }: { path: string }) {
    const close = useCallback(() => onCollapse(), []);
    const [collapsed, setCollapsed] = usePhoneTopBar(path, close);
    return createElement('div', null, createElement('button', { onClick: () => setCollapsed(false) }, collapsed ? 'compact' : 'expanded'), createElement('div', { className: 'scroll-area' }));
  }
  const render = async (path: string) => act(async () => root.render(createElement(View, { path })));
  await render('/m/agent');
  const area = host.querySelector<HTMLDivElement>('.scroll-area')!;
  await act(async () => { area.scrollTop = 15; area.dispatchEvent(new Event('scroll')); });
  expect(host.querySelector('button')?.textContent).toBe('compact'); expect(onCollapse).toHaveBeenCalled();
  await act(async () => { area.scrollTop = 0; area.dispatchEvent(new Event('scroll')); });
  expect(host.querySelector('button')?.textContent).toBe('expanded');
  await act(async () => { area.scrollTop = 20; area.dispatchEvent(new Event('scroll')); });
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  await act(async () => host.querySelector('button')!.click()); expect(host.querySelector('button')?.textContent).toBe('expanded');
  await act(async () => { area.scrollTop = 35; area.dispatchEvent(new Event('scroll')); });
  expect(host.querySelector('button')?.textContent).toBe('expanded');
  now.mockReturnValue(1500);
  await act(async () => { area.scrollTop = 50; area.dispatchEvent(new Event('scroll')); });
  expect(host.querySelector('button')?.textContent).toBe('compact');
  await render('/m/products/7/historique'); expect(host.querySelector('button')?.textContent).toBe('expanded');
  await act(async () => { area.scrollTop = 60; area.dispatchEvent(new Event('scroll')); });
  expect(host.querySelector('button')?.textContent).toBe('expanded');
});

it('ignores scrolls within floating menus and dialogs', async () => {
  const onCollapse = vi.fn();
  function View() { const [collapsed] = usePhoneTopBar('/m', onCollapse); return createElement('div', null, createElement('span', null, collapsed ? 'compact' : 'expanded'), createElement('header', { className: 'phone-topbar' }, createElement('div', { className: 'menu' })), createElement('div', { role: 'dialog' }, createElement('div', { className: 'dialog-scroll' }))); }
  await act(async () => root.render(createElement(View)));
  for (const selector of ['.menu', '.dialog-scroll']) { const area = host.querySelector<HTMLDivElement>(selector)!; await act(async () => { area.scrollTop = 50; area.dispatchEvent(new Event('scroll')); }); }
  expect(host.querySelector('span')?.textContent).toBe('expanded'); expect(onCollapse).not.toHaveBeenCalled();
});

it('keeps local conversations separate per account and ignores the old shared cache', async () => {
  localStorage.setItem('atlas-agent-mobile-msgs', JSON.stringify([{ role: 'assistant', text: 'Ancien compte privé' }]));
  localStorage.setItem('stock_auth_user', 'alice');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  expect(host.textContent).not.toContain('Ancien compte privé');
  const chat = vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse Alice' } } as any);
  const input = host.querySelector<HTMLTextAreaElement>('.ph-agent-input')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Bonjour'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(chat).toHaveBeenCalledOnce(); expect(host.textContent).toContain('Réponse Alice');
  await act(async () => root.render(null)); localStorage.setItem('stock_auth_user', 'bob');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  expect(host.textContent).not.toContain('Réponse Alice'); expect(host.textContent).not.toContain('Ancien compte privé');
  await act(async () => root.render(null)); localStorage.setItem('stock_auth_user', 'alice');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  expect(host.textContent).toContain('Réponse Alice');
});

it('uses one server thread per conversation and starts a fresh one on reset', async () => {
  localStorage.setItem('stock_auth_user', 'agent-user');
  const chat = vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const send = async (text: string) => {
    const field = host.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text); field.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  };
  await send('Un'); await send('Deux');
  const first = chat.mock.calls[0][1]?.thread_id;
  expect(first).toMatch(/^mobile-/); expect(chat.mock.calls[1][1]?.thread_id).toBe(first);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Nouvelle discussion"]')!.click());
  await send('Trois'); expect(chat.mock.calls[2][1]?.thread_id).not.toBe(first);
});

it('shows working Android-style shortcuts and sends suggested prompts', async () => {
  const onTheme = vi.fn(); const onNavigate = vi.fn();
  const chat = vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Aucun article' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile as ComponentType<{ onTheme: typeof onTheme; onNavigate: typeof onNavigate }>, { onTheme, onNavigate })));
  const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!;
  const quick = async (label: string) => {
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions rapides"]')!.click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === label)!.click());
  };
  await quick('Thème sombre'); expect(onTheme).toHaveBeenCalledWith('dark');
  await quick('Scanner'); expect(onNavigate).toHaveBeenCalledWith('/m/scan');
  await act(async () => button('Quels articles sont en rupture ou à réapprovisionner ?').click());
  expect(chat).toHaveBeenCalledWith('Quels articles sont en rupture ou à réapprovisionner ?', expect.objectContaining({ task: 'mobile_field' }));
  expect(host.textContent).toContain('Aucun article'); expect(host.textContent).not.toContain('Thème sombre');
});

it('does not collapse the floating bar for automatic chat scrolling', async () => {
  const onCollapse = vi.fn();
  function View() { const [collapsed] = usePhoneTopBar('/m/agent', onCollapse); return createElement('div', null, createElement('span', null, collapsed ? 'compact' : 'expanded'), createElement('div', { className: 'messages' })); }
  await act(async () => root.render(createElement(View)));
  const area = host.querySelector<HTMLDivElement>('.messages')!;
  await act(async () => { area.dataset.phoneProgrammaticScroll = 'true'; area.scrollTop = 200; area.dispatchEvent(new Event('scroll')); });
  expect(host.querySelector('span')?.textContent).toBe('expanded');
  await act(async () => { delete area.dataset.phoneProgrammaticScroll; area.scrollTop = 215; area.dispatchEvent(new Event('scroll')); });
  expect(host.querySelector('span')?.textContent).toBe('compact');
});

it('keeps the composer above the visual viewport keyboard and cleans up listeners', async () => {
  const listeners: Record<string, () => void> = {};
  const viewport = { height: 500, offsetTop: 0, addEventListener: vi.fn((type: string, fn: () => void) => { listeners[type] = fn; }), removeEventListener: vi.fn() };
  const previous = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  try {
    await act(async () => root.render(createElement(PhoneAgentMobile)));
    const shell = host.querySelector<HTMLElement>('.ph-agent-shell')!;
    expect(shell.style.getPropertyValue('--ph-agent-keyboard-inset')).toBe(`${Math.max(0, window.innerHeight - 500)}px`);
    viewport.height = window.innerHeight; await act(async () => listeners.resize());
    expect(shell.style.getPropertyValue('--ph-agent-keyboard-inset')).toBe('0px');
    await act(async () => root.render(null)); expect(viewport.removeEventListener).toHaveBeenCalledTimes(2);
  } finally { if (previous) Object.defineProperty(window, 'visualViewport', previous); else Reflect.deleteProperty(window, 'visualViewport'); }
});

it('archives and restores conversations locally without overwriting other accounts', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse privée' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('.ph-agent-prompts button')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Nouvelle discussion"]')!.click());
  expect(host.textContent).not.toContain('Réponse privée');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Historique des discussions"]')!.click());
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Quels articles');
  await act(async () => document.body.querySelector<HTMLButtonElement>('.ph-agent-history-list button')!.click());
  expect(host.textContent).toContain('Réponse privée');
  await act(async () => root.render(null)); localStorage.setItem('stock_auth_user', 'bob');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Historique des discussions"]')!.click());
  expect(document.body.querySelector('[role="dialog"]')?.textContent).not.toContain('Quels articles');
});

it('refreshes real context endpoints and displays actual quota or failure', async () => {
  vi.spyOn(api, 'assistStatus').mockResolvedValue({ data: { configured: true } } as any);
  const quota = vi.spyOn(api, 'getAgentPolicy').mockResolvedValue({ data: { blocked: false, isAdmin: false, dailyUsed: 12, dailyLimit: 100, weeklyUsed: 42, weeklyLimit: 500 } });
  vi.spyOn(api, 'assistNextActions').mockResolvedValue({ data: { items: [] } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Actualiser le contexte"]')!.click());
  expect(host.textContent).toContain('Contexte actualisé');
  const openQuota = async () => {
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions Atlas Agent"]')!.click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === 'Quota IA')!.click());
  };
  await openQuota();
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('12 / 100');
  await act(async () => document.body.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click());
  quota.mockRejectedValue(new Error('offline'));
  await openQuota();
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Quota indisponible');
});

it('shows refreshed AI suggestions only for an administrator', async () => {
  vi.spyOn(api, 'assistStatus').mockResolvedValue({ data: { configured: true } } as any);
  vi.spyOn(api, 'getAgentPolicy').mockResolvedValue({ data: { blocked: false, isAdmin: false, dailyUsed: 0, dailyLimit: 100, weeklyUsed: 0, weeklyLimit: 500 } });
  vi.spyOn(api, 'assistNextActions').mockResolvedValue({ data: { items: [{ priority: 1, title: 'Suggestion sensible', detail: 'Vérifier' }] } });
  localStorage.setItem('stock_role', 'stock');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Actualiser le contexte"]')!.click());
  expect(host.textContent).not.toContain('Suggestion sensible');
  await act(async () => root.render(null)); localStorage.setItem('stock_role', 'owner');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Actualiser le contexte"]')!.click());
  expect(host.textContent).toContain('Suggestion sensible');
});

it('renders assistant Markdown safely, leaves user text untouched and copies the original reply', async () => {
  const original = '# Résumé\n\n**Important** et *texte*\n\n- Un\n- Deux\n\n| Stock | Qté |\n| --- | --- |\n| A | 2 |\n\n```js\nconst x = 1;\n```\n\n[Site](https://example.com) [dangereux](javascript:alert(1))\n\n<img src=x onerror=alert(1)> ![externe](https://example.com/tracker.png)';
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: original } } as any);
  const copy = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '**texte utilisateur**'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const answer = host.querySelector('.ph-agent-bubble.assistant')!;
  expect(answer.querySelector('h1')?.textContent).toBe('Résumé');
  expect(answer.querySelector('strong')?.textContent).toBe('Important');
  expect(answer.querySelectorAll('li')).toHaveLength(2); expect(answer.querySelector('table')).not.toBeNull();
  expect(answer.querySelector('pre code')?.textContent).toContain('const x = 1');
  expect(answer.querySelector<HTMLAnchorElement>('a')?.href).toBe('https://example.com/');
  expect(answer.querySelector('a[href^="javascript:"]')).toBeNull(); expect(answer.querySelector('img')).toBeNull();
  expect(host.querySelector('.ph-agent-bubble.user')?.textContent).toBe('**texte utilisateur**');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copier la réponse"]')!.click());
  expect(copy).toHaveBeenCalledWith(original);
});

it('shows native-style quick actions in a new conversation without a dock toggle or data changes', async () => {
  const create = vi.spyOn(api, 'createProduct');
  const onNavigate = vi.fn();
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile as ComponentType<{ onNavigate: typeof onNavigate }>, { onNavigate })));
  expect(host.querySelector('[aria-label="Raccourcis Atlas Agent"]')).toBeNull();
  expect(host.querySelector('[aria-label="Actions rapides"]')?.textContent).toContain('Mon activité');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Plus d’actions rapides"]')!.click());
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent === 'Demander un produit')!.click());
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('produit');
  expect(create).not.toHaveBeenCalled();
  await act(async () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === 'Annuler')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('.ph-agent-prompts button')!.click());
  expect(host.querySelector('[aria-label="Actions rapides"]')).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Nouvelle discussion"]')!.click());
  expect(host.querySelector('[aria-label="Actions rapides"]')).not.toBeNull();
});

it('loads only read-only personal activity and preserves partial source failures', async () => {
  const activity = vi.spyOn(api, 'mobileWorkStatus').mockResolvedValue({ success: true, in_app: { availability: 'available', items: [{ id: '7', title: 'Marbre', status: 'pending' }], next_cursor: '7' }, trackers: { github: { availability: 'unavailable', items: [], next_cursor: null } } });
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Mon activité')!.click());
  expect(activity).toHaveBeenCalledWith(undefined);
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Marbre');
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Source indisponible');
  activity.mockRejectedValueOnce(new Error('offline'));
  await act(async () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent === 'Afficher plus')!.click());
  expect(activity).toHaveBeenLastCalledWith({ source: 'in_app', value: '7' });
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Marbre');
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Impossible de charger');
});

it('shows the full labeled agent dock before scrolling and collapses on deliberate scroll', async () => {
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const dock = host.querySelector<HTMLElement>('.ph-agent-dock')!;
  expect(dock.classList.contains('is-collapsed')).toBe(false);
  expect(dock.querySelector('.ph-agent-dock-title')?.textContent).toBe('Atlas Agent');
  expect(dock.querySelector('.ph-agent-dock-actions')?.querySelectorAll('button').length).toBe(4);
  const msgs = host.querySelector<HTMLElement>('.ph-agent-msgs')!;
  await act(async () => { msgs.scrollTop = 80; msgs.dispatchEvent(new Event('scroll')); });
  expect(dock.classList.contains('is-collapsed')).toBe(true);
  expect(dock.querySelector('.ph-agent-dock-expand')?.textContent).toBe('Atlas Agent');
  await act(async () => dock.querySelector<HTMLButtonElement>('.ph-agent-dock-expand')!.click());
  expect(dock.classList.contains('is-collapsed')).toBe(false);
});


it('deletes an archived conversation only after the server confirms, and retains it on failure', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse' } } as any);
  const remove = vi.spyOn(api, 'deleteAgentThread').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ success: true });
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('.ph-agent-prompts button')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Nouvelle discussion"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Historique des discussions"]')!.click());
  const dialog = document.body.querySelector('[role="dialog"]')!;
  await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label^="Supprimer "]')!.click());
  const confirm = () => [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Confirmer la suppression')!;
  expect(remove).not.toHaveBeenCalled();
  await act(async () => confirm().click());
  expect(dialog.textContent).toContain('Suppression impossible');
  expect(dialog.textContent).toContain('Quels articles');
  await act(async () => confirm().click());
  expect(remove).toHaveBeenCalledTimes(2);
  expect(dialog.textContent).not.toContain('Quels articles');
  expect(dialog.textContent).toContain('Conversation supprimée');
});

it('negotiates Supabase and saves a versioned first turn before the model call', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  localStorage.setItem(`atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:alice`, JSON.stringify({ threadId: 'mobile-old', messages: [{ role: 'user', text: 'Legacy private' }] }));
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [] }, meta: { storage: 'supabase', version: null } } as any);
  let completeFirst!: (value: any) => void;
  const put = vi.spyOn(api, 'putAgentThread').mockImplementationOnce(() => new Promise(resolve => { completeFirst = resolve; })).mockResolvedValueOnce({ data: { storage: 'supabase', version: '2' } } as any);
  const chat = vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Salut' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  expect(host.textContent).not.toContain('Legacy private');
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Bonjour'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(put.mock.calls[0][1]).toMatchObject({ expected_version: null, messages: [{ role: 'user', text: 'Bonjour' }] });
  expect(chat).not.toHaveBeenCalled();
  await act(async () => completeFirst({ data: { storage: 'supabase', version: '1' } }));
  expect(chat).toHaveBeenCalledOnce();
  expect(put.mock.calls[1][1]).toMatchObject({ expected_version: '1', messages: [{ role: 'user', text: 'Bonjour' }, { role: 'assistant', text: 'Salut' }] });
  expect(host.textContent).toContain('Salut');
  expect(localStorage.getItem(`atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:alice`)).toContain('Legacy private');
});

it('keeps the input and does not call the model after a Supabase conflict', async () => {
  localStorage.setItem('stock_auth_user', 'agent-user');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [] }, meta: { storage: 'supabase', version: null } } as any);
  vi.spyOn(api, 'putAgentThread').mockRejectedValue(new Error('Conflit de version'));
  const chat = vi.spyOn(api, 'assistChat');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Bonjour'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(chat).not.toHaveBeenCalled(); expect(input.value).toBe('Bonjour'); expect(host.textContent).toContain('Conflit de version');
});

it('does not show or overwrite old phone history if storage negotiation fails', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  const key = `atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:alice`;
  localStorage.setItem(key, JSON.stringify({ threadId: 'mobile-old', messages: [{ role: 'user', text: 'Legacy secret' }] }));
  vi.mocked(api.assistStatus).mockRejectedValue(new Error('offline'));
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  expect(host.textContent).not.toContain('Legacy secret');
  expect(host.textContent).toContain('Stockage de l’Agent indisponible');
  expect(localStorage.getItem(key)).toContain('Legacy secret');
});

it('warns when the model answered but the versioned reply save fails', async () => {
  localStorage.setItem('stock_auth_user', 'agent-user');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [] }, meta: { storage: 'supabase', version: null } } as any);
  vi.spyOn(api, 'putAgentThread').mockResolvedValueOnce({ data: { storage: 'supabase', version: '1' } } as any).mockRejectedValueOnce(new Error('offline'));
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse reçue' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Bonjour'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(host.textContent).toContain('Réponse reçue');
  expect(host.textContent).toContain('sauvegarde serveur non confirmée');
});

it('shows Supabase server history as read-only without replacing the local draft', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  const list = vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 'desktop-thread', title: 'Serveur privé' }], meta: { storage: 'supabase' } } as any);
  const get = vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Question du serveur' }, { role: 'assistant', text: 'Réponse du serveur' }] }, meta: { storage: 'supabase', version: '2' } } as any);
  const put = vi.spyOn(api, 'putAgentThread');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Brouillon local'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Historique des discussions"]')!.click());
  expect(list).toHaveBeenCalledOnce();
  const section = document.querySelector<HTMLElement>('[aria-label="Conversations serveur"]')!;
  expect(section.textContent).toContain('échanges texte compatibles');
  await act(async () => section.querySelector('button')!.click());
  expect(get).toHaveBeenCalledWith('desktop-thread');
  expect(section.textContent).toContain('Réponse du serveur');
  expect(input.value).toBe('Brouillon local'); expect(put).not.toHaveBeenCalled();
});

it('does not claim an empty server history when the list fails or mode changes', async () => {
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [], meta: { storage: 'r2' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Historique des discussions"]')!.click());
  const section = document.querySelector<HTMLElement>('[aria-label="Conversations serveur"]')!;
  expect(section.textContent).toContain('Historique serveur indisponible');
  expect(section.textContent).not.toContain('Aucune conversation récente sur le serveur');
});

it('retains an unconfirmed reply when an identical server reply has unproven origin', async () => {
  localStorage.setItem('stock_auth_user', 'agent-user');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  const get = vi.spyOn(api, 'getAgentThread').mockResolvedValueOnce({ data: { messages: [] }, meta: { storage: 'supabase', version: null } } as any);
  const put = vi.spyOn(api, 'putAgentThread').mockResolvedValueOnce({ data: { storage: 'supabase', version: '1' } } as any).mockRejectedValueOnce(new Error('ack lost'));
  const chat = vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse sauvegardée mais réponse perdue' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Bonjour'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(host.textContent).toContain('sauvegarde serveur non confirmée');
  const key = Object.keys(localStorage).find(k => k.endsWith(':supabase:pending-reply'))!;
  expect(localStorage.getItem(key)).toContain('Réponse sauvegardée');
  await act(async () => root.render(null));
  get.mockResolvedValueOnce({ data: { messages: [{ role: 'user', text: 'Bonjour' }, { role: 'assistant', text: 'Réponse sauvegardée mais réponse perdue' }] }, meta: { storage: 'supabase', version: '2' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  expect(host.textContent).toContain('Réponse sauvegardée mais réponse perdue');
  expect(host.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(true);
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Réessayer la sauvegarde')!.click());
  expect(chat).toHaveBeenCalledOnce(); expect(put).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem(key)).toContain('Réponse sauvegardée'); expect(host.textContent).toContain('origine ne peut pas être confirmée');
});

it('keeps the recovery record if a server conversation changed elsewhere', async () => {
  localStorage.setItem('stock_auth_user', 'agent-user');
  const key = `atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:agent-user:supabase:pending-reply`;
  const value = JSON.stringify({ threadId: 'mobile-123', prepared: { storage: 'supabase', version: '1', title: 'Question', messages: [{ role: 'user', text: 'Question' }] }, reply: 'Réponse' });
  localStorage.setItem(key, value);
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Autre appareil' }] }, meta: { storage: 'supabase', version: '2' } } as any);
  const put = vi.spyOn(api, 'putAgentThread');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Réessayer la sauvegarde')!.click());
  expect(host.textContent).toContain('Conversation modifiée ailleurs'); expect(put).not.toHaveBeenCalled();
  expect(localStorage.getItem(key)).toBe(value); expect(host.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(true);
});

it('detects a recovery record created by another tab before starting a new turn', async () => {
  localStorage.setItem('stock_auth_user', 'agent-user');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  const get = vi.spyOn(api, 'getAgentThread');
  const chat = vi.spyOn(api, 'assistChat');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Brouillon'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  const key = `atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:agent-user:supabase:pending-reply`;
  localStorage.setItem(key, JSON.stringify({ threadId: 'mobile-other', prepared: { storage: 'supabase', version: '1', title: 'Autre', messages: [{ role: 'user', text: 'Autre' }] }, reply: 'Réponse à récupérer' }));
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(get).not.toHaveBeenCalled(); expect(chat).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Réponse à récupérer'); expect(input.value).toBe('Brouillon');
  expect(input.disabled).toBe(true); expect(localStorage.getItem(key)).not.toBeNull();
});

it('refuses a turn after the mounted account changes and leaves the old cache untouched', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  const get = vi.spyOn(api, 'getAgentThread'); const chat = vi.spyOn(api, 'assistChat');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Bonjour'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  const key = `atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:alice:supabase`;
  const before = localStorage.getItem(key); localStorage.setItem('stock_auth_user', 'bob');
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(get).not.toHaveBeenCalled(); expect(chat).not.toHaveBeenCalled(); expect(localStorage.getItem(key)).toBe(before);
  expect(host.textContent).toContain('compte ou le serveur a changé'); expect(host.querySelector('textarea')).toBeNull();
});

it('preserves a pending reply separately before opening a fresh conversation', async () => {
  localStorage.setItem('stock_auth_user', 'agent-user');
  const prefix = `atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:agent-user:supabase`;
  const value = JSON.stringify({ threadId: 'mobile-123', prepared: { storage: 'supabase', version: '1', title: 'Question', messages: [{ role: 'user', text: 'Question' }] }, reply: 'Réponse non confirmée' });
  localStorage.setItem(`${prefix}:pending-reply`, value);
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('Conserver une copie locale'))!.click());
  expect(localStorage.getItem(`${prefix}:pending-reply`)).toBeNull();
  expect(localStorage.getItem(`${prefix}:history`)).toContain('Réponse non confirmée');
  expect(host.textContent).toContain('sans confirmation de sauvegarde serveur');
  expect(host.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(false);
});


it('keeps an interrupted prepare blocked even if the server currently looks unchanged', async () => {
  localStorage.setItem('stock_auth_user', 'agent-user');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  const get = vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [] }, meta: { storage: 'supabase', version: null } } as any);
  const put = vi.spyOn(api, 'putAgentThread').mockRejectedValue(new Error('ack lost'));
  const chat = vi.spyOn(api, 'assistChat');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Bonjour'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const key = Object.keys(localStorage).find(k => k.endsWith(':supabase:pending-prepare'))!;
  expect(localStorage.getItem(key)).not.toContain('Bonjour'); expect(chat).not.toHaveBeenCalled(); expect(put).toHaveBeenCalledOnce();
  await act(async () => root.render(null));
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  expect(host.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(true);
  get.mockResolvedValueOnce({ data: { messages: [{ role: 'user', text: 'Bonjour' }] }, meta: { storage: 'supabase', version: '1' } } as any);
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Vérifier le serveur')!.click());
  expect(localStorage.getItem(key)).not.toBeNull(); expect(host.textContent).toContain('Aucune écriture automatique');
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Vérifier le serveur')!.click());
  expect(localStorage.getItem(key)).not.toBeNull(); expect(host.textContent).toContain('requête peut encore être en cours');
  expect(chat).not.toHaveBeenCalled(); expect(put).toHaveBeenCalledOnce();
});

it('shows streamed text before completion and retains an interrupted partial response only in memory', async () => {
  let emit!: (event: string, data: any) => void; let reject!: (reason: Error) => void;
  vi.spyOn(api, 'assistChat').mockImplementation((_text, options) => { emit = options!.onAgentEvent!; return new Promise((_, fail) => { reject = fail; }); });
  localStorage.setItem('stock_auth_user', 'stream-user');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Bonjour'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await act(async () => { emit('token', { t: 'Réponse ' }); emit('token', { t: 'partielle' }); });
  expect(host.textContent).toContain('Réponse partielle'); expect(host.textContent).toContain('Atlas Agent répond');
  expect(Object.values(localStorage).join(' ')).not.toContain('Réponse partielle');
  await act(async () => reject(new Error('network')));
  expect(host.textContent).toContain('réponse partielle non confirmée'); expect(input.disabled).toBe(true);
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Écarter la réponse partielle')!.click());
  expect(input.disabled).toBe(false);
});

it('replaces streaming text with the confirmed final answer', async () => {
  let emit!: (event: string, data: any) => void; let finish!: (value: any) => void;
  vi.spyOn(api, 'assistChat').mockImplementation((_text, options) => { emit = options!.onAgentEvent!; return new Promise(resolve => { finish = resolve; }); });
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('Quels articles'))!.click());
  await act(async () => emit('token', { t: 'Bonjour' }));
  await act(async () => finish({ data: { reply: 'Bonjour, réponse complète.' } }));
  expect(host.textContent).toContain('Bonjour, réponse complète.');
  expect(host.textContent).not.toContain('réponse partielle non confirmée');
  expect(host.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(false);
});

it('clears streamed output if the active account changes during a failed request', async () => {
  let emit!: (event: string, data: any) => void; let reject!: (reason: Error) => void;
  vi.spyOn(api, 'assistChat').mockImplementation((_text, options) => { emit = options!.onAgentEvent!; return new Promise((_, fail) => { reject = fail; }); });
  localStorage.setItem('stock_auth_user', 'alice');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('Quels articles'))!.click());
  await act(async () => emit('token', { t: 'Secret Alice' }));
  expect(host.textContent).toContain('Secret Alice');
  localStorage.setItem('stock_auth_user', 'bob');
  await act(async () => reject(new Error('network')));
  expect(host.textContent).not.toContain('Secret Alice');
  expect(host.textContent).toContain('compte ou le serveur a changé');
});

it('recovers an interrupted preview prepare only with a matching server receipt and current version', async () => {
  localStorage.setItem('stock_auth_user', 'agent-user');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase-preview', version_type: 'string', require_expected_version: true, operation_receipts: 'preview-v1' } } } as any);
  const get = vi.spyOn(api, 'getAgentThread').mockResolvedValueOnce({ data: { messages: [] }, meta: { storage: 'supabase-preview', version: null } } as any);
  const put = vi.spyOn(api, 'putAgentThread').mockRejectedValueOnce(new Error('lost acknowledgment'));
  const chat = vi.spyOn(api, 'assistChat');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Question privée'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const key = Object.keys(localStorage).find(k => k.endsWith(':supabase-preview:pending-prepare'))!;
  const marker = JSON.parse(localStorage.getItem(key)!); expect(marker.operation_id).toMatch(/^[a-f0-9]{32}$/); expect(localStorage.getItem(key)).not.toContain('Question privée');
  expect(put.mock.calls[0][1].operation_id).toBe(marker.operation_id); expect(chat).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const receipt = vi.spyOn(api, 'getAgentWriteReceipt').mockResolvedValue({ data: { storage: 'supabase-preview', operation_id: marker.operation_id, version: '1', current_version: '1' } } as any);
  get.mockResolvedValueOnce({ data: { messages: [{ role: 'user', text: 'Question privée' }] }, meta: { storage: 'supabase-preview', version: '2' } } as any);
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Vérifier le serveur')!.click());
  expect(localStorage.getItem(key)).not.toBeNull(); expect(host.textContent).toContain('Conversation modifiée');
  get.mockResolvedValueOnce({ data: { messages: [{ role: 'user', text: 'Question privée' }] }, meta: { storage: 'supabase-preview', version: '1' } } as any);
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Vérifier le serveur')!.click());
  expect(receipt).toHaveBeenCalledTimes(2); expect(localStorage.getItem(key)).toBeNull();
  expect(host.textContent).toContain('Question sauvegardée confirmée par reçu'); expect(chat).not.toHaveBeenCalled();
});

it('uses a matching preview receipt to recover an acknowledged reply without resending chat', async () => {
  localStorage.setItem('stock_auth_user', 'agent-user');
  const prefix = `atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:agent-user:supabase-preview`;
  const operationId = 'a'.repeat(32);
  const record = { threadId: 'mobile-123', prepared: { storage: 'supabase-preview', version: '1', title: 'Question', messages: [{ role: 'user', text: 'Question' }] }, reply: 'Réponse', operationId };
  localStorage.setItem(`${prefix}:pending-reply`, JSON.stringify(record));
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase-preview', version_type: 'string', require_expected_version: true, operation_receipts: 'preview-v1' } } } as any);
  const chat = vi.spyOn(api, 'assistChat'); const put = vi.spyOn(api, 'putAgentThread');
  const receipt = vi.spyOn(api, 'getAgentWriteReceipt').mockResolvedValue({ data: { storage: 'supabase-preview', operation_id: operationId, version: '2', current_version: '2' } } as any);
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [...record.prepared.messages, { role: 'assistant', text: record.reply }] }, meta: { storage: 'supabase-preview', version: '2' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Réessayer la sauvegarde')!.click());
  expect(receipt).toHaveBeenCalledWith(record.threadId, operationId); expect(chat).not.toHaveBeenCalled(); expect(put).not.toHaveBeenCalled();
  expect(localStorage.getItem(`${prefix}:pending-reply`)).toBeNull(); expect(host.textContent).toContain('Réponse sauvegardée.');
});

it('blocks archiving a new conversation while a history deletion is in flight', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse' } } as any);
  let finish!: (value: any) => void;
  vi.spyOn(api, 'deleteAgentThread').mockReturnValue(new Promise(resolve => { finish = resolve; }));
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('.ph-agent-prompts button')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Nouvelle discussion"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('.ph-agent-prompts button')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Historique des discussions"]')!.click());
  const dialog = document.body.querySelector('[role="dialog"]')!;
  await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label^="Supprimer "]')!.click());
  await act(async () => [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Confirmer la suppression')!.click());
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Nouvelle discussion"]')!.disabled).toBe(true);
  await act(async () => finish({ success: true }));
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Nouvelle discussion"]')!.disabled).toBe(false);
  expect(host.textContent).toContain('Réponse');
});

it('resumes a text-only server thread, restores it after reload, and checks its version before sending', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  const original = [{ role: 'user', text: 'Ancienne question' }, { role: 'assistant', text: 'Ancienne réponse' }];
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 'desktop-thread', title: 'Discussion serveur' }], meta: { storage: 'supabase' } } as any);
  const get = vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: original }, meta: { storage: 'supabase', version: '2' } } as any);
  const put = vi.spyOn(api, 'putAgentThread').mockResolvedValueOnce({ data: { storage: 'supabase', version: '3' } } as any).mockResolvedValueOnce({ data: { storage: 'supabase', version: '4' } } as any);
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Nouvelle réponse' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Historique des discussions"]')!.click());
  const section = document.querySelector<HTMLElement>('[aria-label="Conversations serveur"]')!;
  await act(async () => [...section.querySelectorAll('button')].find(b => b.textContent === 'Discussion serveur')!.click());
  await act(async () => [...section.querySelectorAll('button')].find(b => b.textContent === 'Reprendre cette discussion')!.click());
  expect(host.textContent).toContain('Ancienne réponse'); expect(put).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  expect(host.textContent).toContain('Ancienne réponse');
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Nouvelle question'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(get).toHaveBeenCalledTimes(2);
  expect(put).toHaveBeenNthCalledWith(1, 'desktop-thread', expect.objectContaining({ expected_version: '2', messages: [...original, { role: 'user', text: 'Nouvelle question' }] }));
  expect(host.textContent).toContain('Nouvelle réponse');
});

it('does not resume rich server messages or overwrite a different local copy', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  const historyKey = `atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:alice:supabase:history`;
  const local = JSON.stringify([{ threadId: 'desktop-thread', messages: [{ role: 'user', text: 'Copie locale différente' }] }]);
  localStorage.setItem(historyKey, local);
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 'desktop-thread', title: 'Discussion serveur' }], meta: { storage: 'supabase' } } as any);
  const get = vi.spyOn(api, 'getAgentThread').mockResolvedValueOnce({ data: { messages: [{ role: 'user', text: 'Texte', tools: [{ name: 'stock' }] }] }, meta: { storage: 'supabase', version: '2' } } as any).mockResolvedValueOnce({ data: { messages: [{ role: 'user', text: 'Texte' }] }, meta: { storage: 'supabase', version: '2' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Historique des discussions"]')!.click());
  const section = document.querySelector<HTMLElement>('[aria-label="Conversations serveur"]')!;
  const open = () => [...section.querySelectorAll('button')].find(b => b.textContent === 'Discussion serveur')!;
  await act(async () => open().click());
  expect(section.textContent).toContain('Lecture seule'); expect([...section.querySelectorAll('button')].some(b => b.textContent === 'Reprendre cette discussion')).toBe(false);
  await act(async () => open().click());
  await act(async () => [...section.querySelectorAll('button')].find(b => b.textContent === 'Reprendre cette discussion')!.click());
  expect(document.body.textContent).toContain('copie locale différente'); expect(localStorage.getItem(historyKey)).toBe(local); expect(get).toHaveBeenCalledTimes(2);
});

it('preserves an unsent input and refuses to resume a server thread over it', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 'server', title: 'Discussion serveur' }], meta: { storage: 'supabase' } } as any);
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Question' }] }, meta: { storage: 'supabase', version: '1' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Brouillon à garder'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Historique des discussions"]')!.click());
  const section = document.querySelector<HTMLElement>('[aria-label="Conversations serveur"]')!;
  await act(async () => section.querySelector('button')!.click());
  await act(async () => [...section.querySelectorAll('button')].find(b => b.textContent === 'Reprendre cette discussion')!.click());
  expect(document.body.textContent).toContain('brouillon avant de changer'); expect(input.value).toBe('Brouillon à garder');
});

it('refuses to resume when another tab has created a pending reply', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  const pending = `atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:alice:supabase:pending-reply`;
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 'server', title: 'Discussion serveur' }], meta: { storage: 'supabase' } } as any);
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [{ role: 'user', text: 'Question' }] }, meta: { storage: 'supabase', version: '1' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Historique des discussions"]')!.click());
  const section = document.querySelector<HTMLElement>('[aria-label="Conversations serveur"]')!;
  await act(async () => section.querySelector('button')!.click());
  const raw = JSON.stringify({ threadId: 'mobile-other', prepared: { storage: 'supabase', version: '1', title: 'Other', messages: [{ role: 'user', text: 'Question' }] }, reply: 'Pending answer' });
  localStorage.setItem(pending, raw);
  await act(async () => [...section.querySelectorAll('button')].find(b => b.textContent === 'Reprendre cette discussion')!.click());
  expect(document.body.textContent).toContain('sauvegarde locale attend une vérification'); expect(localStorage.getItem(pending)).toBe(raw);
});

it('treats explicit unavailable history as unavailable, never as legacy R2', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  const key = `atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:alice`;
  const saved = JSON.stringify({ threadId: 'old', messages: [{ role: 'user', text: 'Ancienne discussion privée' }] });
  localStorage.setItem(key, saved);
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: null } } as any);
  const list = vi.spyOn(api, 'listAgentThreads'); const chat = vi.spyOn(api, 'assistChat');
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  expect(host.textContent).toContain('Stockage de l’Agent indisponible');
  expect(host.textContent).not.toContain('Ancienne discussion privée');
  expect(localStorage.getItem(key)).toBe(saved); expect(list).not.toHaveBeenCalled(); expect(chat).not.toHaveBeenCalled();
});

it('resumes a long Supabase conversation after restart and sends the full history with the opaque server version', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  const messages = Array.from({ length: 42 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `Message ${i}` }));
  const cache = `atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:alice:supabase`;
  localStorage.setItem(cache, JSON.stringify({ threadId: 'mobile-long', messages }));
  const get = vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages }, meta: { storage: 'supabase', version: 'opaque:Ω/42' } } as any);
  const put = vi.spyOn(api, 'putAgentThread').mockResolvedValueOnce({ data: { storage: 'supabase', version: 'opaque:Ω/43' } } as any).mockResolvedValueOnce({ data: { storage: 'supabase', version: 'opaque:Ω/44' } } as any);
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Suite' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  expect(host.textContent).toContain('Message 0');
  await act(async () => root.render(null));
  expect(JSON.parse(localStorage.getItem(cache)!).messages).toHaveLength(42);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Continuer'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(get).toHaveBeenCalledWith('mobile-long');
  expect(put.mock.calls[0][1]).toMatchObject({ expected_version: 'opaque:Ω/42', messages: [...messages, { role: 'user', text: 'Continuer' }] });
  expect(put.mock.calls[1][1].messages).toHaveLength(44);
});

it('does not archive or change threads while a server deletion is pending', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Réponse' } } as any);
  let finish!: (value: any) => void;
  vi.spyOn(api, 'deleteAgentThread').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('.ph-agent-prompts button')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Nouvelle discussion"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Historique des discussions"]')!.click());
  const dialog = document.body.querySelector('[role="dialog"]')!;
  await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label^="Supprimer "]')!.click());
  await act(async () => [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Confirmer la suppression')!.click());
  expect(dialog.textContent).toContain('Quels articles');
  expect(dialog.querySelector<HTMLButtonElement>('.ph-agent-history-row button')!.disabled).toBe(true);
  await act(async () => finish({ success: true }));
  expect(dialog.textContent).not.toContain('Quels articles');
});

it('immediately hides conversation and open history on an observed account change without deleting the old cache', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  const key = `atlas-agent-mobile-msgs-v2:${encodeURIComponent(window.location.origin)}:alice:supabase`;
  localStorage.setItem(key, JSON.stringify({ threadId: 'mobile-a', messages: [{ role: 'user', text: 'Alice private question' }] }));
  vi.spyOn(api, 'listAgentThreads').mockResolvedValue({ data: [{ id: 'other', title: 'Alice private title' }], meta: { storage: 'supabase' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Historique des discussions"]')!.click());
  expect(document.body.textContent).toContain('Alice private title');
  const saved = localStorage.getItem(key);
  await act(async () => { localStorage.setItem('stock_auth_user', 'bob'); window.dispatchEvent(new Event('storage')); });
  expect(document.body.textContent).not.toContain('Alice private title');
  expect(host.textContent).not.toContain('Alice private question');
  expect(host.textContent).toContain('ancienne conversation est masquée');
  expect(localStorage.getItem(key)).toBe(saved);
});

it('does not accept an in-flight answer if the account changes away and back before it completes', async () => {
  localStorage.setItem('stock_auth_user', 'alice');
  vi.mocked(api.assistStatus).mockResolvedValue({ data: { configured: true, agent_history: { storage: 'supabase', version_type: 'string', require_expected_version: true } } } as any);
  vi.spyOn(api, 'getAgentThread').mockResolvedValue({ data: { messages: [] }, meta: { storage: 'supabase', version: null } } as any);
  const put = vi.spyOn(api, 'putAgentThread').mockResolvedValue({ data: { storage: 'supabase', version: '1' } } as any);
  let finish!: (value: any) => void;
  vi.spyOn(api, 'assistChat').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('.ph-agent-prompts button')!.click());
  expect(put).toHaveBeenCalledTimes(1);
  await act(async () => { localStorage.setItem('stock_auth_user', 'bob'); window.dispatchEvent(new Event('storage')); });
  localStorage.setItem('stock_auth_user', 'alice');
  await act(async () => finish({ data: { reply: 'Late private answer' } }));
  expect(put).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain('Late private answer');
  expect(host.textContent).toContain('ancienne conversation est masquée');
  expect(Object.values(localStorage).join(' ')).not.toContain('Late private answer');
});

it('keeps three contextual suggestions direct and sends an overflow suggestion', async () => {
  localStorage.setItem('stock_role', 'admin');
  vi.spyOn(api, 'getAgentPolicy').mockResolvedValue({ data: { blocked: false, isAdmin: true, dailyUsed: 0, dailyLimit: 0, weeklyUsed: 0, weeklyLimit: 0 } } as any);
  vi.spyOn(api, 'assistNextActions').mockResolvedValue({ data: { items: [1, 2, 3, 4].map(i => ({ title: `Suggestion ${i}`, detail: `Détail ${i}` })) } } as any);
  const chat = vi.spyOn(api, 'assistChat').mockResolvedValue({ data: { reply: 'Reçu' } } as any);
  await act(async () => root.render(createElement(PhoneAgentMobile)));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Actualiser le contexte"]')!.click());
  const group = host.querySelector<HTMLElement>('[aria-label="Suggestions actualisées"]')!;
  expect([...group.querySelectorAll<HTMLButtonElement>(':scope > button')].map(b => b.textContent)).toEqual(['Suggestion 1', 'Suggestion 2', 'Suggestion 3', '']);
  await act(async () => group.querySelector<HTMLButtonElement>('[aria-label="Plus de suggestions actualisées"]')!.click());
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent === 'Suggestion 4')!.click());
  expect(chat).toHaveBeenCalledWith('Suggestion 4 : Détail 4', expect.objectContaining({ task: 'mobile_field' }));
});
