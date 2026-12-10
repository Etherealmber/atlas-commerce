import { getToken, setToken, setProfileCache } from '../auth';
import { getApiBase } from '../config';
import { getCachedFingerprint } from '../fingerprint';
import { isDemoToken, setDemoSession } from './demoSession';

const RETURN_KEY = 'atlas_demo_return_session_v1';
type ReturnSession = { token: string; username: string; base: string; path: string };
export function clearDemoReturn(): void { try { localStorage.removeItem(RETURN_KEY); } catch { /* storage unavailable */ } }
function savedReturn(): ReturnSession | null {
  try { const value = JSON.parse(localStorage.getItem(RETURN_KEY) || 'null'); return value && typeof value.token === 'string' && !isDemoToken(value.token) && typeof value.username === 'string' && value.username && value.base === getApiBase() && (value.path === '/m' || value.path === '/dashboard') ? value : null; } catch { return null; }
}

/** Switch only after the server gives an isolated demo token and a return point is saved. */
export async function startDemoFromRealSession(path: '/m' | '/dashboard'): Promise<void> {
  const token = getToken(); if (!token || isDemoToken(token)) throw new Error('Une session réelle est requise.');
  const base = getApiBase(); const fp = await getCachedFingerprint().catch(() => 'none');
  if (getToken() !== token || getApiBase() !== base) throw new Error('La session a changé. Réessayez.');
  const response = await fetch(`${base}/api/demo/start`, { method:'POST', headers:{ Authorization:`Bearer ${token}`, 'X-Device-Fingerprint':fp }, cache:'no-store' });
  const body = await response.json().catch(() => ({})) as any;
  if (!response.ok || !isDemoToken(body.token) || !body.demo?.active || !Number.isFinite(Number(body.demo.expires_at))) throw new Error(typeof body.error === 'string' ? body.error : 'Mode démo indisponible. Réessayez.');
  if (getToken() !== token || getApiBase() !== base) throw new Error('La session a changé. Réessayez.');
  const username = localStorage.getItem('stock_auth_user') || '';
  if (!username) throw new Error('Retour à votre compte impossible. Reconnectez-vous.');
  const backup = JSON.stringify({ token, username, base, path });
  try { localStorage.setItem(RETURN_KEY, backup); if (localStorage.getItem(RETURN_KEY) !== backup) throw new Error(); } catch { clearDemoReturn(); throw new Error('Stockage de session indisponible : impossible de revenir au compte.'); }
  setToken(body.token, undefined, body.username || 'test', body.role || 'owner');
  setProfileCache({ username: body.username || 'test', role: body.role || 'owner', display_name: 'Compte démo', avatar_url: '' });
  setDemoSession({ started_at:Number(body.demo.started_at), expires_at:Number(body.demo.expires_at), minutes:Number(body.demo.minutes), idle_minutes:Number(body.demo.idle_minutes || body.demo.minutes), window_hours:Number(body.demo.window_hours), message:body.demo.message });
}

let returning: Promise<boolean> | null = null;
/** Restore only after verifying the old credential and same device on the server. */
export function returnFromDemo(): Promise<boolean> {
  if (returning) return returning;
  returning = (async () => {
    const demoToken = getToken(); const saved = savedReturn();
    if (!isDemoToken(demoToken) || !saved) return false;
    try {
      const fp = await getCachedFingerprint().catch(() => 'none');
      const response = await fetch(`${saved.base}/api/auth/me`, { headers:{Authorization:`Bearer ${saved.token}`, 'X-Device-Fingerprint':fp}, cache:'no-store' });
      const body = await response.json().catch(() => ({})) as any;
      if (!response.ok || !body.success || body.data?.username !== saved.username || typeof body.data?.token !== 'string' || !['owner','admin','secretaire','stock','user'].includes(body.data?.role)) return false;
      if (getToken() !== demoToken || getApiBase() !== saved.base || savedReturn()?.token !== saved.token) return false;
      setToken(body.data.token, undefined, body.data.username, body.data.role);
      setProfileCache(body.data);
      clearDemoReturn();
      window.location.assign(saved.path);
      return true;
    } catch { return false; }
  })().finally(() => { returning = null; });
  return returning;
}
