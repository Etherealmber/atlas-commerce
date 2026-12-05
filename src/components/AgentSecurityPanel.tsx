/**
 * v225 — Atlas Agent & Sécurité panel (Settings → profile tab).
 * 2FA toggle (owner), agent governance (quota/blocks, admin restore),
 * OTP-gated privacy deletes (agent data / account), logged-in devices popup.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api';
import { getToken } from '../auth';
import { getApiBase } from '../config';
import AgentUsagePreview from './AgentUsagePreview';
import { quotaCommitted } from '../lib/agentQuota';

type Policy = { blocked: boolean; userId?: number | null; ownerUid?: string | null; quotaPreview?: boolean; isAdmin: boolean; dailyUsed: number; weeklyUsed: number; dailyReserved?: number; weeklyReserved?: number; dailyLimit: number; weeklyLimit: number; dailyResetsAt?: string; weeklyResetsAt?: string };
type OtpFlow = { kind: 'agent'; message: string; code?: string } | null;

function fmtReset(iso?: string): string {
  if (!iso) return 'au prochain cycle';
  try {
    return new Date(iso).toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
  } catch { return 'au prochain cycle'; }
}

export default function AgentSecurityPanel({ isOwner, role }: { isOwner: boolean; role: string }) {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [policyError, setPolicyError] = useState(false);
  const [controls, setControls] = useState<any[]>([]);
  // v0.7.7 — accès agent : popup dédié, même patron que « Appareils connectés »
  const [showAccess, setShowAccess] = useState(false);
  const [otp, setOtp] = useState<OtpFlow>(null);
  const [otpInput, setOtpInput] = useState('');
  const [busy, setBusy] = useState('');
  const loadGeneration = useRef(0);

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    const token = getToken(); const origin = getApiBase();
    const current = () => loadGeneration.current === generation && getToken() === token && getApiBase() === origin;
    setPolicy(null); setControls([]);
    try {
      setPolicyError(false);
      const p = await api.getAgentPolicy();
      if (!current()) return;
      const d = p?.data as Partial<Policy> | undefined;
      if (d) {
        setPolicy({
          ...d,
          blocked: !!d.blocked,
          isAdmin: !!d.isAdmin,
          dailyUsed: Number(d.dailyUsed) || 0,
          weeklyUsed: Number(d.weeklyUsed) || 0,
          dailyReserved: Number(d.dailyReserved) || 0,
          weeklyReserved: Number(d.weeklyReserved) || 0,
          dailyLimit: Number(d.dailyLimit) || 0,
          weeklyLimit: Number(d.weeklyLimit) || 0,
        });
      }
    } catch { if (!current()) return; setPolicy(null); setPolicyError(true); }
    if ((isOwner || role === 'admin') && current()) {
      try { const c = await api.getAgentControls(); if (current()) setControls(Array.isArray(c?.data) ? c.data : []); } catch { /* */ }
    }
  }, [isOwner, role]);

  useEffect(() => {
    void load();
    const refresh = () => { void load(); };
    window.addEventListener('storage', refresh);
    window.addEventListener('atlas-profile-changed', refresh);
    return () => { loadGeneration.current++; window.removeEventListener('storage', refresh); window.removeEventListener('atlas-profile-changed', refresh); };
  }, [load]);

  const startOtp = async (kind: 'agent') => {
    setBusy(kind);
    try {
      const res = await api.requestAgentDataOtp();
      setOtp({ kind, message: res?.message || 'Code demandé.', code: res?.otp });
      setOtpInput('');
    } catch (e: any) {
      setOtp({ kind, message: e?.message || 'Impossible de demander le code.' });
    } finally {
      setBusy('');
    }
  };

  const confirmOtp = async () => {
    if (!otp) return;
    setBusy(otp.kind);
    try {
      await api.deleteAgentData(otpInput.trim());
      // Do not erase pending operations or another account's local recovery data.
      setOtp(null);
      void load();
    } catch (e: any) {
      setOtp({ ...otp, message: e?.message || 'Code refusé.' });
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <div className="card" style={{ marginBottom: 16 }}>
        <h3 style={{ marginTop: 0 }}>Atlas Agent & Sécurité</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Gouvernance de l’agent IA : quotas, verrouillage anti-injection, accès utilisateurs et
          suppressions protégées par OTP. (2FA et appareils connectés : onglet Profil → « Sécurité du compte ».)
        </p>

        <div className="form-row">
          <label>Identifiant du compte Atlas (D1)</label>
          <div style={{ overflowWrap: 'anywhere', fontFamily: 'monospace' }}><bdi dir="ltr" translate="no">{policy?.ownerUid || (policy?.userId != null ? policy.userId : 'Indisponible pour ce compte')}</bdi></div>
          <small className="muted">Identifiant Atlas enregistré dans D1 : UUID pour le propriétaire, numéro pour les autres comptes. Distinct d’un UID Supabase Auth.</small>
        </div>
        <div className="form-row">
          <label>Atlas Agent — statut</label>
          <div>
            {!policy ? <strong>{policyError ? 'Statut indisponible' : 'Chargement…'}</strong> : policy.blocked ? (
              <strong style={{ color: 'var(--atlas-danger, #b91c1c)' }}>Accès suspendu (rétablissement par un administrateur)</strong>
            ) : (
              <strong>Actif</strong>
            )}
            {policy?.isAdmin && <span className="muted" style={{ marginLeft: 8 }}>Admin : sans limite</span>}
          </div>
          {policy && !policy.blocked && (
            <div className="ac-quota">
              {!policy.isAdmin && ((policy.dailyReserved ?? 0) > 0 || (policy.weeklyReserved ?? 0) > 0) && <p>Des jetons réservés peuvent rester indisponibles après le changement de cycle jusqu’à leur réconciliation.</p>}
              {policy.isAdmin && <p>Administrateur sans limite : jetons communiqués par le fournisseur et enregistrés au mieux. Les appels antérieurs, les usages non communiqués ou non enregistrés peuvent manquer.</p>}
              <div className="ac-quota-row">
                <div className="ac-quota-head">
                  <span>{policy.isAdmin ? 'Utilisation quotidienne · illimité' : 'Quota quotidien'}</span>
                  <strong>{policy.isAdmin ? `${policy.dailyUsed.toLocaleString('fr-FR')} jetons enregistrés` : `${policy.dailyUsed.toLocaleString('fr-FR')} utilisés + ${(policy.dailyReserved ?? 0).toLocaleString('fr-FR')} réservés / ${policy.dailyLimit.toLocaleString('fr-FR')} jetons`}</strong>
                </div>
                {!policy.isAdmin && <div className="ac-quota-bar" role="progressbar" aria-valuemin={0} aria-valuemax={policy.dailyLimit} aria-valuenow={Math.min(policy.dailyLimit, quotaCommitted(policy.dailyUsed, policy.dailyReserved ?? 0))}>
                  <i className={!policy.isAdmin && quotaCommitted(policy.dailyUsed, policy.dailyReserved ?? 0) >= policy.dailyLimit ? 'full' : !policy.isAdmin && quotaCommitted(policy.dailyUsed, policy.dailyReserved ?? 0) > policy.dailyLimit * 0.8 ? 'warn' : undefined} style={{ width: `${policy.dailyLimit > 0 ? Math.min(100, Math.round((quotaCommitted(policy.dailyUsed, policy.dailyReserved ?? 0) / policy.dailyLimit) * 100)) : 0}%` }} />
                </div>}
                <span className="ac-quota-reset">Changement de cycle {fmtReset(policy.dailyResetsAt)} (minuit UTC)</span>
              </div>
              <div className="ac-quota-row">
                <div className="ac-quota-head">
                  <span>{policy.isAdmin ? 'Utilisation hebdomadaire · illimité' : 'Quota hebdomadaire'}</span>
                  <strong>{policy.isAdmin ? `${policy.weeklyUsed.toLocaleString('fr-FR')} jetons enregistrés` : `${policy.weeklyUsed.toLocaleString('fr-FR')} utilisés + ${(policy.weeklyReserved ?? 0).toLocaleString('fr-FR')} réservés / ${policy.weeklyLimit.toLocaleString('fr-FR')} jetons`}</strong>
                </div>
                {!policy.isAdmin && <div className="ac-quota-bar" role="progressbar" aria-valuemin={0} aria-valuemax={policy.weeklyLimit} aria-valuenow={Math.min(policy.weeklyLimit, quotaCommitted(policy.weeklyUsed, policy.weeklyReserved ?? 0))}>
                  <i className={!policy.isAdmin && quotaCommitted(policy.weeklyUsed, policy.weeklyReserved ?? 0) >= policy.weeklyLimit ? 'full' : !policy.isAdmin && quotaCommitted(policy.weeklyUsed, policy.weeklyReserved ?? 0) > policy.weeklyLimit * 0.8 ? 'warn' : undefined} style={{ width: `${policy.weeklyLimit > 0 ? Math.min(100, Math.round((quotaCommitted(policy.weeklyUsed, policy.weeklyReserved ?? 0) / policy.weeklyLimit) * 100)) : 0}%` }} />
                </div>}
                <span className="ac-quota-reset">Changement de cycle {fmtReset(policy.weeklyResetsAt)} (lundi 00:00 UTC)</span>
              </div>
            </div>
          )}
        </div>

        {policy?.quotaPreview === true && <AgentUsagePreview isAdmin={policy.isAdmin} />}

        {(isOwner || role === 'admin') && controls.length > 0 && (
          <div className="form-row">
            <label>Accès agent des utilisateurs</label>
            <div>
              <button type="button" className="btn secondary" onClick={() => setShowAccess(true)}>
                Gérer les accès ({controls.length ?? '…'})
              </button>
            </div>
          </div>
        )}

        <div className="form-row">
          <label>Données Atlas Agent</label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn secondary" disabled={busy === 'agent'} onClick={() => void startOtp('agent')}>
              Supprimer mes conversations serveur (OTP)
            </button>
          </div>
          <small className="muted">Les conversations récentes sont supprimées du serveur ; le nettoyage des images et des conversations expirées est différé. En mode Supabase, les données locales en attente et les anciennes conversations R2 ne sont pas supprimées.</small>
        </div>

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
              <button type="button" className="btn primary" disabled={busy === otp.kind} onClick={() => void confirmOtp()}>
                Confirmer
              </button>
              <button type="button" className="btn secondary" onClick={() => setOtp(null)}>Annuler</button>
            </div>
          </div>
        )}
      </div>

      {showAccess && createPortal(
        <div className="modal-overlay" onClick={() => setShowAccess(false)}>
          <div className="modal" style={{ maxWidth: 560, width: '94vw' }} onClick={(e) => e.stopPropagation()}>
            <button type="button" className="modal-x modal-close" aria-label="Fermer" onClick={() => setShowAccess(false)}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
            <h2>Accès agent des utilisateurs</h2>
            <p className="muted" style={{ marginTop: 0 }}>
              Suspendez ou rétablissez l’accès à l’Atlas Agent compte par compte (abus ou injection de prompt).
              Un compte suspendu voit sa barre de saisie masquée et un popup d’explication.
            </p>
            {(controls || []).length === 0 && <p className="muted">Aucun compte enregistré.</p>}
            <div className="ac-device-list">
              {(controls || []).map((ctl: any) => (
                <div key={ctl.username} className="ac-device-row">
                  <span className="ac-device-ico" aria-hidden>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
                  </span>
                  <div className="ac-device-main">
                    <strong>
                      {ctl.username}
                      <span className="ac-device-chip">{ctl.blocked ? 'suspendu' : 'ok'}</span>
                    </strong>
                    <span className="ac-device-meta">
                      {ctl.blocked
                        ? 'Accès verrouillé — barre de saisie masquée, popup affiché.'
                        : 'Accès normal (quotas appliqués).'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="ac-device-revoke"
                    onClick={async () => {
                      try {
                        await api.setAgentAccess(ctl.username, ctl.blocked ? 'restore' : 'block');
                        void load();
                      } catch { /* */ }
                    }}
                  >
                    {ctl.blocked ? 'Rétablir' : 'Suspendre'}
                  </button>
                </div>
              ))}
            </div>
            <div className="ac-modal-foot">
              <button type="button" className="btn secondary" onClick={() => setShowAccess(false)}>Fermer</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
