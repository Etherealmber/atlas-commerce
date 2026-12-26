import { getToken } from '../auth';
import { getCachedFingerprint } from '../fingerprint';
import { BASE } from '../api';
import { uiToast } from '../components/AppDialogs';
import { beginBusyWork } from './desktopBusyState';

const inFlight = new Set<string>();
const EXPORT_TIMEOUT_MS = 120_000;

/** Download an export. The deadline covers fingerprint lookup, request and body read. */
export async function downloadExport(path: string, filename: string): Promise<boolean> {
  const token = getToken();
  if (!token) {
    uiToast('Session expirée. Reconnectez-vous.', 'error');
    return false;
  }
  const key = `${token}\n${path}`;
  if (inFlight.has(key)) {
    uiToast('Cet export est déjà en cours.', 'error');
    return false;
  }
  inFlight.add(key);
  const endBusy = beginBusyWork('pending-transfer');
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error('Export timed out'));
      }, EXPORT_TIMEOUT_MS);
    });
    const prepare = async () => {
      const fp = await getCachedFingerprint();
      if (controller.signal.aborted) throw new Error('Export timed out');
      const res = await fetch(`${BASE}${path}`, {
        signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, 'X-Device-Fingerprint': fp, Accept: 'application/zip, text/csv, application/json, */*' },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        return { error: (err as any).error || `Export impossible (${res.status})` };
      }
      const cd = res.headers.get('Content-Disposition') || '';
      const m = cd.match(/filename="?([^";]+)"?/i);
      const finalName = (m?.[1] || filename || 'export.csv').trim();
      const blob = await res.blob();
      return { blob, finalName };
    };
    const result = await Promise.race([prepare(), deadline]);
    if (result.error) { uiToast(result.error, 'error'); return false; }
    if (!result.blob || result.blob.size < 3) {
      uiToast('Export vide — aucun fichier à télécharger.', 'error');
      return false;
    }
    const url = URL.createObjectURL(result.blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = result.finalName!;
      document.body.appendChild(a);
      try { a.click(); } finally { a.remove(); }
    } finally { URL.revokeObjectURL(url); }
    uiToast(`Fichier téléchargé : ${result.finalName}`, 'success');
    return true;
  } catch {
    uiToast(timedOut ? 'Export trop long. Réessayez.' : 'Réseau indisponible. Réessayez.', 'error');
    return false;
  } finally {
    clearTimeout(timer);
    inFlight.delete(key);
    endBusy();
  }
}
