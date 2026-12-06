import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { getToken, getUsername, switchSavedAccount, type SavedAccount } from '../../auth';
import { getApiBase } from '../../config';
import { getCachedFingerprint } from '../../fingerprint';
import { DefaultAvatar } from '../ui/DefaultAvatar';

/** Each saved profile is fetched using that account's session, never its stored avatar URL. */
export function SavedAccountItem({ account }: { account: SavedAccount }) {
  const [name, setName] = useState(account.username);
  const [photo, setPhoto] = useState('');
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    let cancelled = false;
    let objectUrl = '';
    const controller = new AbortController();
    const activeToken = getToken(); const activeUser = getUsername(); const base = getApiBase();
    const current = () => !cancelled && getToken() === activeToken && getUsername() === activeUser && getApiBase() === base;
    setName(account.username); setPhoto('');
    void (async () => {
      const fp = await getCachedFingerprint().catch(() => 'none');
      if (!current()) return;
      const headers = { Authorization: `Bearer ${account.token}`, 'X-Device-Fingerprint': fp || 'none' };
      const profile = await fetch(`${base}/api/auth/me`, { headers, cache:'no-store', redirect:'error', signal:controller.signal });
      if (!profile.ok || !current()) return;
      const body = await profile.json() as { data?: { username?: unknown; display_name?: unknown; avatar_url?: unknown } };
      if (!current() || typeof body?.data?.username !== 'string' || body.data.username.toLowerCase() !== account.username.toLowerCase()) return;
      if (typeof body.data.display_name === 'string' && body.data.display_name.trim()) setName(body.data.display_name.trim().slice(0,100));
      if (typeof body.data.avatar_url !== 'string' || !body.data.avatar_url.trim()) return;
      const response = await fetch(`${base}/api/me/avatar`, { headers, cache:'no-store', redirect:'error', signal:controller.signal });
      if (!response.ok || !current() || !/^image\/(?:png|jpeg|webp|gif)(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) return;
      const blob = await response.blob();
      if (!current() || !blob.size || blob.size > 4_000_000) return;
      objectUrl = URL.createObjectURL(blob); setPhoto(objectUrl);
    })().catch(() => { /* Keep the local default on expired sessions or network errors. */ });
    return () => { cancelled = true; controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [account.username, account.token]);
  useEffect(() => { if (image.current && photo) image.current.src = photo; }, [photo]);
  return <button type="button" role="menuitem" className="ac-user-dropdown-item" onClick={() => switchSavedAccount(account.username)}>
    <span className="ac-user-dropdown-ico ac-user-dropdown-ico--avatar" aria-hidden="true">
      {photo ? <img ref={image} className="ac-user-saved-avatar" alt="" onError={() => setPhoto('')} /> : <DefaultAvatar className="ac-user-saved-avatar" />}
    </span>
    <span><b dir="auto">{name}</b><i dir="auto">@{account.username} · Basculer</i></span>
    <ChevronRight className="ac-user-dropdown-chev" size={14} aria-hidden />
  </button>;
}
