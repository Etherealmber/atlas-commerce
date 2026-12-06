// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { DEFAULT_AGENT_PREFERENCES } from '../../shared/agentPreferences';

const { get, put, toast, session } = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), toast: vi.fn(), session: { token: 'session-a', refreshed: false } }));
vi.mock('../api', () => ({ api: { getAgentPreferences: get, setAgentPreferences: put } }));
vi.mock('../auth', () => ({ getToken: () => session.token, getRefreshedTokenFor: (token: string) => session.refreshed && token === 'session-a' && session.token === 'session-b' ? 'session-b' : null }));
vi.mock('../config', () => ({ getApiBase: () => '' }));
vi.mock('../components/AppDialogs', () => ({ uiToast: toast }));
import { useAgentPreferences } from '../lib/useAgentPreferences';

it('does not fetch while closed, protects saved preferences after load failure and retries', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  get.mockReset().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: { ...DEFAULT_AGENT_PREFERENCES, effort: 'Hard', memory: false } });
  put.mockReset().mockResolvedValue({});
  let state: ReturnType<typeof useAgentPreferences>;
  function Example({ open }: {open: boolean}) { state = useAgentPreferences(open); return null; }
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(Example, {open: false})));
    expect(get).not.toHaveBeenCalled();
    await act(async () => root.render(createElement(Example, {open: true})));
    expect(state!.failed).toBe(true); expect(state!.ready).toBe(false);
    await act(async () => state!.update({ memory: true }));
    expect(put).not.toHaveBeenCalled();
    await act(async () => state!.retry());
    expect(state!.ready).toBe(true); expect(state!.preferences.effort).toBe('Hard');
    await act(async () => state!.update({ memory: true }));
    expect(put).toHaveBeenCalledWith({ ...DEFAULT_AGENT_PREFERENCES, effort: 'Hard', memory: true });
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('flushes an already selected change when the panel closes before the queued write', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  get.mockReset().mockResolvedValue({ data: DEFAULT_AGENT_PREFERENCES }); put.mockReset().mockResolvedValue({});
  let state: ReturnType<typeof useAgentPreferences>;
  function Example({ open }: {open: boolean}) { state = useAgentPreferences(open); return null; }
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(Example, {open: true})));
    await act(async () => { state!.update({ memory: false }); root.render(createElement(Example, {open: false})); });
    expect(put).toHaveBeenCalledWith({ ...DEFAULT_AGENT_PREFERENCES, memory: false });
  } finally { await act(async () => root.unmount()); host.remove(); }
});

 it('reports a failed queued save even if the panel was closed', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  get.mockReset().mockResolvedValue({ data: DEFAULT_AGENT_PREFERENCES }); put.mockReset(); toast.mockReset();
  let fail!: (error: Error) => void;
  put.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  let state: ReturnType<typeof useAgentPreferences>;
  function Example({ open }: {open: boolean}) { state = useAgentPreferences(open); return null; }
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(Example, { open: true })));
    await act(async () => state!.update({ memory: false }));
    await act(async () => root.render(createElement(Example, { open: false })));
    await act(async () => fail(new Error('offline')));
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('Impossible d’enregistrer'), 'error');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

 it('accepts a verified token refresh during loading and queued saves', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  session.token = 'session-a'; session.refreshed = false;
  get.mockReset().mockImplementation(async () => { session.token = 'session-b'; session.refreshed = true; return { data: DEFAULT_AGENT_PREFERENCES }; });
  put.mockReset().mockResolvedValue({});
  let state: ReturnType<typeof useAgentPreferences>;
  function Example() { state = useAgentPreferences(); return null; }
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(Example)));
    expect(state!.ready).toBe(true);
    session.token = 'session-a'; session.refreshed = false;
    put.mockImplementationOnce(async () => { session.token = 'session-b'; session.refreshed = true; });
    await act(async () => { state!.update({ memory: false }); state!.update({ webSearch: true }); });
    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[1][0]).toMatchObject({ memory: false, webSearch: true });
  } finally { await act(async () => root.unmount()); host.remove(); session.token = 'session-a'; session.refreshed = false; }
});
