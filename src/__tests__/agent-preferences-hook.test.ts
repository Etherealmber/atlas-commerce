// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { DEFAULT_AGENT_PREFERENCES } from '../../shared/agentPreferences';

const { get, put, toast } = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), toast: vi.fn() }));
vi.mock('../api', () => ({ api: { getAgentPreferences: get, setAgentPreferences: put } }));
vi.mock('../auth', () => ({ getToken: () => 'session-a' }));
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
