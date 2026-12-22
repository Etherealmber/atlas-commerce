/* v225 — Atlas Agent policy, quota, account access and protected data actions. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Activity, AlertTriangle, Check, LockKeyhole, RefreshCw, ShieldCheck, Trash2, Users, UserRound, X } from 'lucide-react';
import { api } from '../api';
import { getToken } from '../auth';
import { getApiBase } from '../config';
import AgentUsagePreview from './AgentUsagePreview';
import { quotaCommitted } from '../lib/agentQuota';
import './settings/agent-settings.css';

type Policy = {
  blocked: boolean;
  userId?: number | null;
  ownerUid?: string | null;
  quotaPreview?: boolean;
  isAdmin: boolean;
  dailyUsed: number;
  weeklyUsed: number;
  dailyReserved: number | null;
  weeklyReserved: number | null;
  dailyLimit: number;
  weeklyLimit: number;
  dailyResetsAt?: string;
  weeklyResetsAt?: string;
};
type OtpFlow = { kind: 'agent'; message: string; code?: string } | null;

function fmtReset(iso?: string): string {
  if (!iso) return 'au prochain cycle';
  try {
    const date = new Date(iso);
    if (!Number.isFinite(date.getTime())) return 'au prochain cycle';
    return date.toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
  } catch { return 'au prochain cycle'; }
}

function counter(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parsePolicy(raw: unknown): Policy {
  if (!raw || typeof raw !== 'object') throw new Error('agent_policy_unavailable');
  const data = raw as Record<string, unknown>;
  const dailyUsed = counter(data.dailyUsed), weeklyUsed = counter(data.weeklyUsed);
  const dailyLimit = counter(data.dailyLimit), weeklyLimit = counter(data.weeklyLimit);
  if (typeof data.blocked !== 'boolean' || typeof data.isAdmin !== 'boolean' || dailyUsed === null || weeklyUsed === null || dailyLimit === null || weeklyLimit === null) {
    throw new Error('agent_policy_invalid');
  }
  const dailyReserved = data.dailyReserved == null ? null : counter(data.dailyReserved);
  const weeklyReserved = data.weeklyReserved == null ? null : counter(data.weeklyReserved);
  return {
    blocked: data.blocked,
    userId: typeof data.userId === 'number' && Number.isSafeInteger(data.userId) ? data.userId : null,
    ownerUid: typeof data.ownerUid === 'string' ? data.ownerUid : null,
    quotaPreview: data.quotaPreview === true,
    isAdmin: data.isAdmin,
    dailyUsed,
    weeklyUsed,
    dailyReserved,
    weeklyReserved,
    dailyLimit,
    weeklyLimit,
    dailyResetsAt: typeof data.dailyResetsAt === 'string' ? data.dailyResetsAt : undefined,
    weeklyResetsAt: typeof data.weeklyResetsAt === 'string' ? data.weeklyResetsAt : undefined,
  };
}

function QuotaMeter({ label, used, reserved, limit, reset, admin }: { label: string; used: number; reserved: number | null; limit: number; reset: string; admin: boolean }) {
  const measured = reserved === null ? used : quotaCommitted(used, reserved);
  const percent = limit > 0 ? Math.min(100, Math.round(measured / limit * 100)) : 0;
  const barTone = measured >= limit && limit > 0 ? 'is-full' : measured > limit * 0.8 ? 'is-warning' : '';
  const meterLabel = reserved === null ? `${label} · jetons utilisés seulement, réservations non communiquées` : label;
  return (
    <div className="agent-security__quota-meter">
      <div className="agent-security__quota-meter-head">
        <span>{admin ? `${label} · illimité` : label}</span>
        <strong>{admin
          ? `${used.toLocaleString('fr-FR')} jetons enregistrés`
          : reserved === null
            ? `${used.toLocaleString('fr-FR')} utilisés · réservations non suivies / ${limit.toLocaleString('fr-FR')} jetons`
            : `${used.toLocaleString('fr-FR')} utilisés + ${reserved.toLocaleString('fr-FR')} réservés / ${limit.toLocaleString('fr-FR')} jetons`}</strong>
      </div>
      {!admin && <div className="agent-security__quota-bar" role="progressbar" aria-label={meterLabel} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(limit, measured)} aria-valuetext={reserved === null ? `${used} jetons utilisés confirmés; réservations non communiquées` : `${measured} jetons utilisés ou réservés`}><i className={barTone} style={{ width: `${percent}%` }} /></div>}
      <p>{admin ? 'Consommation enregistrée, sans plafond Agent. Les usages non communiqués ou non enregistrés peuvent manquer.' : `${reserved === null ? 'Les réservations ne sont pas fournies par le serveur. ' : ''}Prochain changement de cycle : ${fmtReset(reset)}.`}</p>
    </div>
  );
}

function LoadingRows({ count = 2, label = 'Chargement…' }: { count?: number; label?: string | null }) {
  return <div className="agent-security__skeleton-panel" role={label ? 'status' : undefined} aria-label={label || undefined}>
    {label && <span className="agent-security__loading-label">{label}</span>}
    {Array.from({ length: count }, (_, index) => <span className="agent-settings__skeleton" key={index} />)}
  </div>;
}

export default function AgentSecurityPanel({ isOwner, role }: { isOwner: boolean; role: string }) {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [policyLoading, setPolicyLoading] = useState(true);
  const [policyError, setPolicyError] = useState(false);
  const [controls, setControls] = useState<any[]>([]);
  const [controlsLoading, setControlsLoading] = useState(true);
  const [controlsError, setControlsError] = useState(false);
  const [showAccess, setShowAccess] = useState(false);
  const [otp, setOtp] = useState<OtpFlow>(null);
  const [otpInput, setOtpInput] = useState('');
  const [busy, setBusy] = useState('');
  const loadGeneration = useRef(0);
  const canManageAccess = isOwner || role === 'admin';

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    const token = getToken(), origin = getApiBase();
    const current = () => loadGeneration.current === generation && getToken() === token && getApiBase() === origin;
    setPolicyLoading(true);
    setPolicyError(false);
    setControlsError(false);
    setControlsLoading(canManageAccess);

    const policyTask = (async () => {
      try {
        const response = await api.getAgentPolicy();
        if (!current()) return;
        setPolicy(parsePolicy(response?.data));
      } catch {
        if (current()) { setPolicy(null); setPolicyError(true); }
      } finally {
        if (current()) setPolicyLoading(false);
      }
    })();

    const controlsTask = canManageAccess ? (async () => {
      try {
        const response = await api.getAgentControls();
        if (!current()) return;
        if (!Array.isArray(response?.data)) throw new Error('agent_controls_invalid');
        setControls(response.data);
      } catch {
        if (current()) { setControls([]); setControlsError(true); }
      } finally {
        if (current()) setControlsLoading(false);
      }
    })() : Promise.resolve().then(() => {
      if (current()) { setControls([]); setControlsLoading(false); }
    });

    await Promise.all([policyTask, controlsTask]);
  }, [canManageAccess]);

  useEffect(() => {
    const reset = () => {
      loadGeneration.current++;
      setPolicy(null); setControls([]); setPolicyError(false); setControlsError(false);
      setPolicyLoading(true); setControlsLoading(canManageAccess);
      void load();
    };
    reset();
    window.addEventListener('storage', reset);
    window.addEventListener('atlas-profile-changed', reset);
    return () => {
      loadGeneration.current++;
      window.removeEventListener('storage', reset);
      window.removeEventListener('atlas-profile-changed', reset);
    };
  }, [canManageAccess, load]);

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
      // Preserve pending local operations and another account's recovery data.
      setOtp(null);
      void load();
    } catch (e: any) {
      setOtp({ ...otp, message: e?.message || 'Code refusé.' });
    } finally {
      setBusy('');
    }
  };

  const ownerId = policy?.ownerUid || (policy?.userId != null ? policy.userId : null);
  return (
    <>
      <section className="agent-security" data-settings-anchor="agent-security" aria-labelledby="agent-security-title" aria-busy={policyLoading && !policy}>
        <header className="agent-settings__header">
          <div className="agent-settings__title-group">
            <span className="agent-settings__icon"><ShieldCheck size={19} aria-hidden="true" /></span>
            <div>
              <p className="agent-settings__eyebrow">ATLAS AGENT · ACCÈS &amp; QUOTAS</p>
              <h2 id="agent-security-title">Atlas Agent &amp; Sécurité</h2>
              <p>Suivez l’accès à l’Agent, la consommation de jetons et les actions sensibles protégées par code OTP.</p>
            </div>
          </div>
          {(policy || policyLoading) && <span className="agent-settings__live-badge">{policyLoading ? 'Actualisation…' : 'État du compte'}</span>}
        </header>

        <div className="agent-security__summary">
          <section className="agent-security__info-card" aria-labelledby="agent-account-id-title" aria-busy={policyLoading && !policy}>
            <div><UserRound size={17} aria-hidden="true" /><h3 id="agent-account-id-title">Identifiant du compte Atlas (D1)</h3></div>
            {policyLoading && !policy ? <LoadingRows count={1} /> : policy ? (
              <>
                <bdi className="agent-security__account-id" dir="ltr" translate="no">{ownerId ?? 'Non communiqué par le serveur'}</bdi>
                <small className="agent-security__help">UUID pour le propriétaire, numéro pour les autres comptes. Distinct d’un UID Supabase Auth.</small>
              </>
            ) : (
              <div className="agent-security__retry-line"><p>Identifiant non disponible : le statut du compte n’a pas été chargé.</p><button type="button" className="secondary agent-security__refresh-button" onClick={() => void load()}><RefreshCw size={13} />Réessayer</button></div>
            )}
          </section>

          <section className="agent-security__info-card" aria-labelledby="agent-access-status-title" aria-busy={policyLoading && !policy}>
            <div><LockKeyhole size={17} aria-hidden="true" /><h3 id="agent-access-status-title">Statut d’accès</h3></div>
            {policyLoading && !policy ? <LoadingRows count={1} /> : policy ? (
              <>
                <div className="agent-security__status-line" role="status">
                  <span className={`agent-security__state-badge${policy.blocked ? ' is-blocked' : ''}`}>
                    {policy.blocked ? <><AlertTriangle size={14} />Accès suspendu</> : <><ShieldCheck size={14} />Actif</>}
                  </span>
                  {policy.isAdmin && <span className="agent-security__role-badge">Administrateur · sans limite</span>}
                  {policyLoading && <span className="agent-settings__live-badge">Actualisation en cours</span>}
                </div>
                <small className="agent-security__help">{policy.blocked ? 'Le rétablissement doit être effectué par un administrateur.' : 'Les limites et accès sont appliqués par le serveur.'}</small>
              </>
            ) : (
              <div className="agent-security__retry-line"><p>{policyError ? 'Statut indisponible. Aucun accès n’est supposé.' : 'Chargement du statut…'}</p><button type="button" className="secondary agent-security__refresh-button" onClick={() => void load()}><RefreshCw size={13} />Réessayer</button></div>
            )}
          </section>
        </div>

        <section className="agent-security__quota-card" aria-labelledby="agent-quota-title" aria-busy={policyLoading && !policy}>
          <div className="agent-security__quota-head">
            <div>
              <div className="agent-security__quota-intro"><Activity size={17} aria-hidden="true" /><h3 id="agent-quota-title">Consommation &amp; quotas</h3></div>
              <p>Jetons enregistrés et réservés, avec remise à zéro en UTC.</p>
            </div>
            {policy && !policy.blocked && <span className="agent-settings__count">{policy.isAdmin ? 'Sans plafond Agent' : 'Suivi quotidien & hebdomadaire'}</span>}
          </div>
          {policyLoading && !policy ? (
            <div className="agent-security__skeleton-quota" role="status" aria-label="Chargement des quotas">
              <LoadingRows count={2} label="Chargement des quotas…" /><LoadingRows count={2} label={null} />
            </div>
          ) : policyError || !policy ? (
            <div className="agent-security__retry-line" role="status"><p>Quotas indisponibles. Les valeurs ne sont pas supposées être à zéro.</p><button type="button" className="secondary agent-security__refresh-button" onClick={() => void load()}><RefreshCw size={13} />Réessayer</button></div>
          ) : policy.blocked ? (
            <p className="agent-security__quota-notice" role="status">L’accès à l’Agent est suspendu : aucun nouveau quota n’est présenté comme disponible.</p>
          ) : (
            <>
              {!policy.isAdmin && (policy.dailyReserved === null || policy.weeklyReserved === null) && <p className="agent-security__quota-notice">Le serveur ne communique pas les réservations pour toutes les périodes ; les barres montrent uniquement les jetons confirmés comme utilisés.</p>}
              {!policy.isAdmin && ((policy.dailyReserved ?? 0) > 0 || (policy.weeklyReserved ?? 0) > 0) && <p className="agent-security__quota-notice">Des jetons réservés peuvent rester indisponibles après le changement de cycle jusqu’à leur réconciliation.</p>}
              {policy.isAdmin && <p className="agent-security__quota-notice">Les appels antérieurs, les usages non communiqués ou non enregistrés peuvent manquer des totaux.</p>}
              <div className="agent-security__quota-grid">
                <QuotaMeter label="Quota quotidien" used={policy.dailyUsed} reserved={policy.dailyReserved} limit={policy.dailyLimit} reset={policy.dailyResetsAt || 'au prochain cycle'} admin={policy.isAdmin} />
                <QuotaMeter label="Quota hebdomadaire" used={policy.weeklyUsed} reserved={policy.weeklyReserved} limit={policy.weeklyLimit} reset={policy.weeklyResetsAt || 'au prochain cycle'} admin={policy.isAdmin} />
              </div>
              {policyLoading && <p className="agent-settings__refresh-note" role="status">Actualisation des quotas… Les dernières valeurs chargées restent affichées.</p>}
            </>
          )}
        </section>

        {policy?.quotaPreview === true && <div className="agent-security__quota-card"><AgentUsagePreview isAdmin={policy.isAdmin} /></div>}

        {canManageAccess && (
          <section className="agent-security__management-card" aria-labelledby="agent-access-management-title" aria-busy={controlsLoading}>
            <div className="agent-security__card-head">
              <div><Users size={17} aria-hidden="true" /><h3 id="agent-access-management-title">Accès Agent des utilisateurs</h3></div>
              <span className="agent-settings__section-meta">Réservé aux administrateurs</span>
            </div>
            <p className="agent-security__card-copy">Suspendez ou rétablissez l’accès compte par compte. Un compte suspendu ne peut plus utiliser l’Agent.</p>
            {controlsLoading ? <div className="agent-security__loading-row" role="status"><span className="agent-settings__skeleton" /><span>Chargement des comptes…</span></div> : controlsError ? (
              <div className="agent-security__retry-line" role="status"><p>La liste des accès n’a pas pu être chargée. Aucun compte n’est supposé absent.</p><button type="button" className="secondary agent-security__refresh-button" onClick={() => void load()}><RefreshCw size={13} />Réessayer</button></div>
            ) : (
              <div className="agent-security__manage-action">
                <span>{controls.length === 0 ? 'Aucun compte utilisateur répertorié.' : `${controls.length.toLocaleString('fr-FR')} compte(s) à gérer.`}</span>
                <button type="button" className="secondary" onClick={() => setShowAccess(true)}>Gérer les accès{controls.length > 0 ? ` · ${controls.length}` : ''}</button>
              </div>
            )}
          </section>
        )}

        <section className="agent-security__privacy-card" aria-labelledby="agent-data-title">
          <div className="agent-security__card-head">
            <div><Trash2 size={17} aria-hidden="true" /><h3 id="agent-data-title">Données Atlas Agent</h3></div>
            <span className="agent-security__role-badge">Confirmation OTP</span>
          </div>
          <p className="agent-security__card-copy">Supprimez les conversations récentes du serveur après vérification par code. Le nettoyage des images et des conversations expirées est différé ; les données locales en attente et l’historique R2 ne sont pas supprimés.</p>
          <div className="agent-security__privacy-action">
            <button type="button" className="btn secondary" disabled={busy === 'agent'} onClick={() => void startOtp('agent')}>
              <Trash2 size={15} />{busy === 'agent' ? 'Vérification…' : 'Supprimer mes conversations serveur'}
            </button>
          </div>
          {otp && (
            <div className="modal-note agent-security__otp">
              <p style={{ margin: '0 0 8px' }}>{otp.message}</p>
              {otp.code && <p style={{ margin: '0 0 8px' }}>Code (environnement local) : <code>{otp.code}</code></p>}
              <div className="ac-otp-row">
                <input value={otpInput} onChange={event => setOtpInput(event.target.value)} placeholder="Code OTP" inputMode="numeric" autoComplete="one-time-code" style={{ maxWidth: 140 }} />
                <button type="button" className="btn primary" disabled={busy === otp.kind} onClick={() => void confirmOtp()}><Check size={14} aria-hidden="true" />{busy === otp.kind ? 'Suppression…' : 'Confirmer'}</button>
                <button type="button" className="btn secondary" onClick={() => setOtp(null)}><X size={14} aria-hidden="true" />Annuler</button>
              </div>
            </div>
          )}
        </section>
      </section>

      {showAccess && createPortal(
        <div className="modal-overlay" onClick={() => setShowAccess(false)}>
          <div className="modal" style={{ maxWidth: 560, width: '94vw' }} onClick={event => event.stopPropagation()}>
            <button type="button" className="modal-x modal-close" aria-label="Fermer" onClick={() => setShowAccess(false)}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
            <h2>Accès Agent des utilisateurs</h2>
            <p className="muted" style={{ marginTop: 0 }}>Suspendez ou rétablissez l’accès à l’Atlas Agent compte par compte (abus ou injection de prompt). Un compte suspendu voit sa barre de saisie masquée et un message d’explication.</p>
            {controlsLoading ? <p className="agent-security__modal-empty" role="status">Chargement de la liste des comptes…</p>
              : controlsError ? <p className="agent-security__modal-empty" role="alert">La liste n’a pas pu être chargée. Fermez cette fenêtre puis réessayez.</p>
                : controls.length === 0 ? <p className="agent-security__modal-empty">Aucun compte utilisateur répertorié.</p> : null}
            <div className="ac-device-list">
              {controls.map((ctl: any) => (
                <div key={ctl.username} className="ac-device-row">
                  <span className="ac-device-ico" aria-hidden>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
                  </span>
                  <div className="ac-device-main">
                    <strong>{ctl.username}<span className="ac-device-chip">{ctl.blocked ? 'suspendu' : 'ok'}</span></strong>
                    <span className="ac-device-meta">{ctl.blocked ? 'Accès verrouillé — barre de saisie masquée, message affiché.' : 'Accès normal (quotas appliqués).'}</span>
                  </div>
                  <button type="button" className="ac-device-revoke" onClick={async () => {
                    try { await api.setAgentAccess(ctl.username, ctl.blocked ? 'restore' : 'block'); void load(); } catch { /* error is reflected by the next read if available */ }
                  }}>{ctl.blocked ? 'Rétablir' : 'Suspendre'}</button>
                </div>
              ))}
            </div>
            <div className="ac-modal-foot"><button type="button" className="btn secondary" onClick={() => setShowAccess(false)}>Fermer</button></div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
