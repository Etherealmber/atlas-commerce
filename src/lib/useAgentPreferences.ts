import { useEffect, useRef, useState } from 'react';
import { DEFAULT_AGENT_PREFERENCES, validAgentPreferences, type AgentPreferences } from '../../shared/agentPreferences';
import { getRefreshedTokenFor, getToken } from '../auth';

const sameSession = (token: string | null) => getToken() === token || (!!token && getRefreshedTokenFor(token) === getToken());
import { getApiBase } from '../config';
import { api } from '../api';
import { uiToast } from '../components/AppDialogs';

export function useAgentPreferences(enabled = true) {
  const [preferences, setPreferences] = useState<AgentPreferences>(DEFAULT_AGENT_PREFERENCES);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(preferences);
  const queue = useRef(Promise.resolve());
  const epoch = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    setReady(false); setFailed(false);
    const token = getToken(), base = getApiBase(), current = ++epoch.current;
    const active = () => epoch.current === current && sameSession(token) && getApiBase() === base;
    // A reopen must not read before an earlier queued change has reached the server.
    void queue.current.catch(() => {}).then(() => {
      if (!active()) throw new Error('Session changed');
      return api.getAgentPreferences();
    }).then(({ data }) => {
      if (!validAgentPreferences(data)) throw new Error('Invalid preferences');
      if (active()) { latest.current = data; setPreferences(data); setReady(true); }
    }).catch(() => { if (active()) { setFailed(true); uiToast('Préférences Agent indisponibles. Réessayez.', 'error'); } });
    return () => { epoch.current++; };
  }, [enabled, attempt]);
  const update = (patch: Partial<AgentPreferences>) => {
    if (!ready) return;
    const next = { ...latest.current, ...patch };
    latest.current = next; setPreferences(next);
    const token = getToken(), base = getApiBase();
    queue.current = queue.current.catch(() => {}).then(async () => {
      // Closing the panel must not discard an already selected change.
      if (!sameSession(token) || getApiBase() !== base) return;
      try { await api.setAgentPreferences(next); }
      catch { if (sameSession(token) && getApiBase() === base) uiToast('Impossible d’enregistrer les préférences Agent. Réessayez.', 'error'); }
    });
  };
  return { preferences, ready, failed, retry: () => setAttempt(n => n + 1), update };
}
