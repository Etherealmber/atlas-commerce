import { useEffect, useState, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { startSessionGuard, type SessionCheckResult } from '../auth';

/** Do not mount authenticated pages until the initial session check and any
 * role refresh have settled. A network failure keeps the token intact. */
export default function SessionHydrationGate({ children }: { children: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<SessionCheckResult | 'pending'>('pending');
  useEffect(() => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) { setState('unavailable'); return; }
    setState('pending');
    return startSessionGuard(setState);
  }, [attempt]);
  useEffect(() => {
    if (state !== 'unavailable') return;
    const reconnect = () => { setState('pending'); setAttempt(value => value + 1); };
    window.addEventListener('online', reconnect);
    return () => window.removeEventListener('online', reconnect);
  }, [state]);

  if (state === 'invalid') return <Navigate to="/login?reason=UNAUTHORIZED" replace />;
  if (state === 'ready') return <>{children}</>;
  if (state === 'pending') return <main role="status" aria-live="polite">Vérification de la session…</main>;
  return <main role="alert">
    <p>Impossible de vérifier la session. Vérifiez votre connexion et réessayez.</p>
    <button type="button" onClick={() => { setState('pending'); setAttempt(value => value + 1); }}>Réessayer</button>
  </main>;
}
