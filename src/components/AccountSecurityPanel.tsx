/**
 * v0.7.7 — Sécurité du COMPTE (Settings → onglet Profil) :
 * 2FA (owner), appareils connectés (popup « Appareils connectés ») et
 * suppression de compte protégée par OTP. Ces lignes vivaient avant dans
 * l'onglet Atlas Agent : ce n'était pas leur place.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Monitor, RefreshCw, X } from 'lucide-react';
import { api } from '../api';
import { useLang } from '../i18n/core';
import { cityName, countryName } from '../i18n/places';

type Device = { fingerprint: string; full: string; last_ip: string; last_seen: string; user_agent: string; current: boolean; device_label?: string; city?: string; country?: string };
type OtpFlow = { kind: 'account'; message: string; code?: string } | null;

export default function AccountSecurityPanel({ isOwner, role }: { isOwner: boolean; role: string }) {
  useLang();
  const [twoFa, setTwoFa] = useState<boolean | null>(null);
  const [twoFaStatus, setTwoFaStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [devicesStatus, setDevicesStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [securityMessage, setSecurityMessage] = useState('');
  const [showDevices, setShowDevices] = useState(false);
  const [revokedNote, setRevokedNote] = useState(false);
  const [otp, setOtp] = useState<OtpFlow>(null);
  const [otpInput, setOtpInput] = useState('');
  const [busy, setBusy] = useState('');
  const twoFaReadGeneration = useRef(0);

  const load = useCallback(async () => {
    setDevicesStatus('loading');
    try { const d = await api.getDevices(); setDevices(d?.data || []); setDevicesStatus('ready'); }
    catch { setDevices(null); setDevicesStatus('error'); }
    if (isOwner) {
      const generation = ++twoFaReadGeneration.current;
      setTwoFaStatus('loading');
      try {
        const t = await api.get2fa();
        if (generation === twoFaReadGeneration.current) {
          setTwoFa(!!t?.data?.enabled);
          setTwoFaStatus('ready');
        }
      } catch {
        if (generation === twoFaReadGeneration.current) {
          setTwoFa(null);
          setTwoFaStatus('error');
        }
      }
    }
  }, [isOwner]);

  useEffect(() => { void load(); }, [load]);

  const startOtp = async () => {
    setBusy('account');
    try {
      const res = await api.requestAccountOtp();
      setOtp({ kind: 'account', message: res?.message || 'Code demandé.', code: res?.otp });
      setOtpInput('');
    } catch (e: any) {
      setOtp({ kind: 'account', message: e?.message || 'Impossible de demander le code.' });
    } finally {
      setBusy('');
    }
  };

  const confirmOtp = async () => {
    if (!otp) return;
    setBusy('account');
    try {
      await api.deleteAccount(otpInput.trim());
      localStorage.clear();
      window.location.assign('/login');
      return;
    } catch (e: any) {
      setOtp({ ...otp, message: e?.message || 'Code refusé.' });
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <section className="ac-panel ac-settings-security-card ac-account-security" aria-labelledby="account-security-title">
        <div className="ac-settings-panel-head">
          <div>
            <h2 id="account-security-title">Sécurité du compte</h2>
            <span className="ac-settings-panel-sub">Authentification, appareils connectés et protection du compte.</span>
          </div>
        </div>

        <div className="ac-account-security__rows">
          {isOwner && (
            <div className="ac-account-security__row">
              <div className="ac-account-security__copy">
                <strong>Double authentification (2FA)</strong>
                <span>OTP demandé à chaque connexion, y compris sur un appareil de confiance.</span>
              </div>
              <button
                type="button"
                className={twoFa ? 'btn primary' : 'btn secondary'}
                aria-pressed={twoFa === true}
                disabled={twoFa === null || busy === '2fa'}
                onClick={async () => {
                  setBusy('2fa'); setSecurityMessage('');
                  try {
                    const res = await api.put2fa(!twoFa);
                    twoFaReadGeneration.current += 1;
                    setTwoFa(!!res?.data?.enabled); setTwoFaStatus('ready');
                  } catch { setSecurityMessage('Impossible de modifier la 2FA. Réessayez.'); }
                  finally { setBusy(''); }
                }}
              >
                {busy === '2fa' ? 'Enregistrement…' : twoFa !== null ? twoFa ? '2FA activée' : '2FA désactivée' : twoFaStatus === 'loading' ? 'Vérification…' : 'État indisponible'}
              </button>
            </div>
          )}

          <div className="ac-account-security__row">
            <div className="ac-account-security__copy">
              <strong>Appareils connectés</strong>
              <span>{devicesStatus === 'ready' ? `${devices?.length || 0} appareil(s) enregistré(s). Révoquez ceux que vous ne reconnaissez pas.` : devicesStatus === 'error' ? 'La liste n’a pas pu être chargée.' : 'Chargement de la liste…'}</span>
            </div>
            <button type="button" className="btn secondary" disabled={devicesStatus === 'loading'} onClick={() => setShowDevices(true)}>
              <Monitor size={14} aria-hidden="true" /> {devicesStatus === 'loading' ? 'Chargement…' : `Voir les appareils (${devices?.length ?? 0})`}
            </button>
            {devicesStatus === 'error' && <button type="button" className="btn secondary" onClick={() => void load()}><RefreshCw size={14} aria-hidden="true" />Réessayer</button>}
          </div>

          {role !== 'owner' && (
            <div className="ac-account-security__row">
              <div className="ac-account-security__copy"><strong>Suppression du compte</strong><span>Un code OTP est exigé avant toute suppression.</span></div>
              <button type="button" className="btn danger" disabled={busy === 'account'} onClick={() => void startOtp()}>
                Supprimer mon compte
              </button>
            </div>
          )}
        </div>

        {securityMessage && <p className="ac-account-security__message" role="alert">{securityMessage}</p>}
        {isOwner && twoFaStatus === 'error' && <div className="ac-account-security__retry"><p className="ac-account-security__message" role="status">État de la double authentification indisponible. Réessayez plus tard.</p><button type="button" className="btn secondary" onClick={() => void load()}>Actualiser la sécurité</button></div>}

        {otp && (
          <div className="modal-note" style={{ marginTop: 12 }}>
            <p style={{ margin: '0 0 8px' }}>{otp.message}</p>
            {otp.code && <p style={{ margin: '0 0 8px' }}>Code (environnement local) : <code>{otp.code}</code></p>}
            <div className="ac-otp-row">
              <input
                value={otpInput}
                onChange={(e) => setOtpInput(e.target.value)}
                placeholder="Code OTP"
                inputMode="numeric"
                autoComplete="one-time-code"
                style={{ maxWidth: 140 }}
              />
              <button type="button" className="btn primary" disabled={busy === 'account'} onClick={() => void confirmOtp()}>
                <Check size={14} aria-hidden="true" /> Confirmer
              </button>
              <button type="button" className="btn secondary" onClick={() => setOtp(null)}><X size={14} aria-hidden="true" /> Annuler</button>
            </div>
          </div>
        )}
      </section>

      {showDevices && createPortal(
        <div className="modal-overlay" onClick={() => setShowDevices(false)}>
          <div className="modal" style={{ maxWidth: 560, width: '94vw' }} onClick={(e) => e.stopPropagation()}>
            <button type="button" className="modal-x modal-close" aria-label="Fermer" onClick={() => setShowDevices(false)}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
            <h2>Appareils connectés</h2>
            <p className="muted" style={{ marginTop: 0 }}>
              Chaque appareil qui s’est connecté à ce compte. Révoquez ceux que vous ne reconnaissez pas.
            </p>
            {devicesStatus === 'loading' && <p className="muted" role="status">Chargement de la liste des appareils…</p>}
            {devicesStatus === 'error' && <p className="ac-account-security__message" role="alert">La liste des appareils est indisponible. Fermez cette fenêtre puis réessayez.</p>}
            {devicesStatus === 'ready' && (devices || []).length === 0 && <p className="muted">Aucun appareil enregistré.</p>}
            <div className="ac-device-list">
              {(devices || []).map((d) => {
                const isAndroid = /android/i.test(String(d.user_agent || ''));
                return (
                  <div key={d.full} className="ac-device-row">
                    <span className="ac-device-ico" aria-hidden>
                      {isAndroid ? (
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18.5h2" /></svg>
                      ) : (
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="2.5" y="4" width="19" height="12.5" rx="2" /><path d="M8 20.5h8M12 16.5v4" /></svg>
                      )}
                    </span>
                    <div className="ac-device-main">
                      <strong>
                        {d.current ? 'Cet appareil' : d.device_label || d.fingerprint}
                        {d.current && <span className="ac-device-chip">actuel</span>}
                      </strong>
                      <span className="ac-device-ua">{d.user_agent}</span>
                      <span className="ac-device-meta">
                        {d.last_seen} · IP {d.last_ip}
                        {(d.city || d.country) ? ` · ${[cityName(d.city), countryName(d.country)].filter(Boolean).join(', ')}` : ''}
                      </span>
                    </div>
                    {!d.current && (
                      <button
                        type="button"
                        className="ac-device-revoke"
                        onClick={async () => {
                          try {
                            await api.revokeDevice(d.full);
                            setDevices((prev) => (prev || []).filter((x) => x.full !== d.full));
                            setRevokedNote(true);
                          } catch { /* */ }
                        }}
                      >
                        Révoquer
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {revokedNote && (
              <p className="ac-device-note" role="status">
                Appareil révoqué : un code OTP lui sera demandé à sa prochaine connexion.
              </p>
            )}
            <div className="ac-modal-foot">
              <button type="button" className="btn secondary" onClick={() => setShowDevices(false)}>Fermer</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
