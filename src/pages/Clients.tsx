import { Mail as FollowMail } from 'lucide-react';
import { Eye as TriageEye } from 'lucide-react';
import { X as SweepX } from 'lucide-react';
import TopPageActions from '../components/TopPageActions';
import { BarChart3, FileText, UserPlus } from 'lucide-react';
import { TimedUndoDelete } from '../components/ui';
import ListPager from '../components/ui/ListPager';
import { onAgentDraft } from '../lib/agentDraft';
import { useEffect, useState } from 'react';
import EmptyState from '../components/EmptyState';
import { useWizard, StepBody, WizardFoot, WizardHeader, WizardIntro, type WizardStepDef } from '../components/ui/FormWizard';
import { validateClientForm, isEmail } from '../lib/formValidate';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import PasswordConfirm from '../components/PasswordConfirm';
import SaveFeedback from '../components/SaveFeedback';
import { openReport } from '../lib/reports';
import NumberField from '../components/NumberField';
import RefreshIconButton from '../components/RefreshIconButton';
import PageSkeleton from '../components/PageSkeleton';
import '../components/erp/crm-parties.css';
import { FloatingPortal } from '../components/FloatingPortal';
import { ModalFormError } from '../components/ModalFormFeedback';
import { MetricSpark, MetricTrend } from '../components/MetricSpark';

const CLIENT_STEPS: readonly WizardStepDef[] = [
  { id: 'identity', label: 'Identité', hint: 'Nom du client et identifiants fiscaux.' },
  { id: 'contact', label: 'Contact', hint: 'Adresse, ville, téléphone et e-mail.' },
  { id: 'options', label: 'Options', hint: 'Exonération TVA et plafond de crédit.' },
];

export default function Clients() {
  const navigate = useNavigate();
  const [list, setList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [show, setShow] = useState(false);
  const [sitChoice, setSitChoice] = useState<null | { id: number; name: string; ice: string }>(null);
  const [mailChoice, setMailChoice] = useState<null | { email: string; name: string }>(null);

  const [searchParams] = useSearchParams();
  const [search, setSearch] = useState(() => searchParams.get('q') || '');
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 20;
  useEffect(() => { setPage(0); }, [search]);
  useEffect(() => {
    const q = searchParams.get('q') || '';
    if (q) setSearch(q);
  }, [searchParams]);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState('');
  const [, setFieldErrors] = useState<Record<string, string>>({});
  const [saveMsg, setSaveMsg] = useState('');
  const [saveMsgType, setSaveMsgType] = useState<'success' | 'error'>('success');
  const [form, setForm] = useState({ name: '', ice: '', if_number: '', address: '', city: '', phone: '', email: '', tax_exempt: false as boolean, credit_limit: 0 as number });
  const [editId, setEditId] = useState<number | null>(null);
  const wz = useWizard(3);
  const [deleteArmId, setDeleteArmId] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [pwOpen, setPwOpen] = useState(false);
  const [pwTitle, setPwTitle] = useState('');
  const [pwDesc, setPwDesc] = useState('');
  const [pendingAction, setPendingAction] = useState<null | ((password: string) => Promise<void>)>(null);

  const flash = (msg: string, type: 'success' | 'error' = 'success') => {
    setSaveMsg(msg); setSaveMsgType(type);
    setTimeout(() => setSaveMsg(''), 4500);
  };

  const load = (soft = false) => {
    if (soft) setRefreshing(true);
    else setLoading(true);
    api.getClients().then((r) => setList(r.data)).finally(() => {
      setLoading(false);
      setRefreshing(false);
    });
  };
  
  useEffect(() => {
    const onLists = () => {
      try { load(true); } catch { /* */ }
    };
    window.addEventListener('atlas-lists-refresh', onLists as EventListener);
    return () => window.removeEventListener('atlas-lists-refresh', onLists as EventListener);
  }, []);

  
  useEffect(() => {
    const d = (window as any).__atlasClientDraft;
    if (!d || (!list.length && d.mode === 'edit')) return;
    if (!(d.open || d.mode === 'create' || d.mode === 'edit')) return;
    const pre = (d.prefill || {}) as any;
    if (d.mode === 'edit' && pre.name) {
      const found = list.find((c: any) => String(c.name || '').toLowerCase().includes(String(pre.name).toLowerCase()));
      if (found) {
        openEdit(found);
        (window as any).__atlasClientDraft = null;
        return;
      }
    }
    if (d.open || d.mode === 'create') {
      setEditId(null);
      setForm({
        name: pre.name || '',
        ice: pre.ice || '',
        if_number: '',
        address: pre.address || '',
        city: pre.city || '',
        phone: pre.phone || '',
        email: pre.email || '',
        tax_exempt: false,
        credit_limit: 0,
      });
      setFieldErrors({});
      setModalError('');
      wz.reset(); setShow(true);
      (window as any).__atlasClientDraft = null;
    }
  }, [list]);

  
  useEffect(() => {
    return onAgentDraft((d) => {
      if (d.entity && d.entity !== 'client') return;
      
      const pre = (d.prefill || {}) as any;
      setEditId(null);
      setForm({
        name: pre.name || '',
        ice: pre.ice || '',
        if_number: '',
        address: pre.address || '',
        city: pre.city || '',
        phone: pre.phone || '',
        email: pre.email || '',
        tax_exempt: false,
        credit_limit: 0,
      });
      setFieldErrors({});
      setModalError('');
      setShow(true);

    });
  }, []);

  useEffect(() => { load(); }, []);

  const filtered = list.filter((c) =>
    !search ||
    c.name?.toLowerCase().includes(search.toLowerCase()) ||
    c.ice?.toLowerCase().includes(search.toLowerCase()) ||
    c.city?.toLowerCase().includes(search.toLowerCase())
  );

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const paged = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const allFilteredSelected = paged.length > 0 && paged.every((c) => selected.has(c.id));

  const toggleOne = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleAllFiltered = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        paged.forEach((c) => next.delete(c.id));
      } else {
        paged.forEach((c) => next.add(c.id));
      }
      return next;
    });
  };

  const openCreate = () => {
    setEditId(null);
    setForm({ name: '', ice: '', if_number: '', address: '', city: '', phone: '', email: '', tax_exempt: false, credit_limit: 0 });
    setFieldErrors({});
    setShow(true);
  };

  const openEdit = (c: any) => {
    setEditId(Number(c.id));
    setForm({
      name: c.name || '',
      ice: c.ice || '',
      if_number: c.if_number || '',
      address: c.address || '',
      city: c.city || '',
      phone: c.phone || '',
      email: c.email || '',
      tax_exempt: !!c.tax_exempt,
      credit_limit: Number(c.credit_limit) || 0,
    });
    setFieldErrors({});
    setShow(true);
  };

  const save = async () => {
    const fe = validateClientForm(form);
    setFieldErrors(fe);
    if (Object.keys(fe).length) return; // erreurs affichées sous chaque champ
    setModalError('');
    setSaving(true);
    try {
      if (editId) {
        await api.updateClient(editId, form);
        flash('Client mis à jour.');
      } else {
        await api.createClient(form);
        flash('Client enregistré dans la base de données avec succès.');
      }
      setShow(false);
      setEditId(null);
      setForm({ name: '', ice: '', if_number: '', address: '', city: '', phone: '', email: '', tax_exempt: false, credit_limit: 0 });
      load(true);
    } catch (e: any) {
      setModalError(e?.message || 'Enregistrement impossible');
    } finally {
      setSaving(false);
    }
  };

  const openDelete = (ids?: number[]) => {
    const targetIds = ids && ids.length ? ids : Array.from(selected);
    if (!targetIds.length) { flash('Sélectionnez au moins un client.', 'error'); return; }
    setSelected(new Set(targetIds));
    setPwTitle(targetIds.length === 1 ? 'Supprimer le client' : `Supprimer ${targetIds.length} clients`);
    setPwDesc('Cette action est définitive. Confirmez pour continuer.');
    setPendingAction(() => async (password: string) => {
      const res = targetIds.length === 1
        ? await api.deleteClient(targetIds[0], password || undefined as any)
        : await api.bulkDeleteClients(targetIds, password);
      flash((res as any).message || 'Client(s) supprimé(s).');
      setPwOpen(false); setPendingAction(null);
      setSelected(new Set());
      load(true);
    });
    setPwOpen(true);
  };

  if (loading) return <div className="atlas-crm clients-page"><PageSkeleton variant="kpis3-list" /></div>;

  return (
    <div className="atlas-crm clients-page">
      <div className="page-header dock-page-header">
        <h1 className="sr-only">Clients</h1>
        <TopPageActions>
          <RefreshIconButton onClick={() => load(true)} loading={refreshing} />
          {selected.size > 0 && (
            <TimedUndoDelete
              deleteLabel={`Supprimer (${selected.size})`}
              undoLabel="Annuler"
              initialSeconds={10}
              onConfirm={() => openDelete()}
            />
          )}
          <button type="button" onClick={openCreate} title="Ajouter un client"><UserPlus size={16} aria-hidden="true" /><span className="tpa-label">Ajouter un client</span></button>
        </TopPageActions>
      </div>

      <SaveFeedback message={saveMsg} type={saveMsgType} />

      {(() => {
        const totalDue = list.reduce((s, c) => s + Number((c as any).balance_due || 0), 0);
        const withDue = list.filter((c) => Number((c as any).balance_due || 0) > 0.001).length;
        const now = new Date();
        const ym = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
        const newMonth = list.filter((c) => String((c as any).created_at || '').startsWith(ym)).length;
        return (
          <div className="ac-metric-grid ac-metric-grid--3" style={{ marginBottom: 16 }}>
            <div className="ac-metric">
              <div className="as-label">Solde total dû</div>
              <div className="as-value" style={{ fontSize: '1.35rem' }}>{Math.round(totalDue).toLocaleString('fr-FR')} MAD<MetricTrend k="receivables" invert /></div>
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>{`sur ${withDue} compte${withDue !== 1 ? 's' : ''}`}</div>
              {withDue > 0 && <span className="badge" style={{ marginTop: 6, background: 'var(--ac-ui-warn-bg, #fef3c7)', color: 'var(--ac-ui-warn-ink, #92400e)' }}>à relancer</span>}
              <MetricSpark k="receivables" invert unit="money" />
            </div>
            <div className="ac-metric">
              <div className="as-label">Nouveaux ce mois</div>
              <div className="as-value" style={{ fontSize: '1.35rem' }}>{newMonth}<MetricTrend k="clients_new" /></div>
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>clients ajoutés</div>
              <MetricSpark k="clients_new" />
            </div>
            <div className="ac-metric">
              <div className="as-label">Comptes actifs</div>
              <div className="as-value" style={{ fontSize: '1.35rem' }}>{list.length}<MetricTrend k="clients_total" /></div>
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>dans le fichier</div>
              <MetricSpark k="clients_total" />
            </div>
          </div>
        );
      })()}

      <div className="ac-panel ac-products-filters">
        <div className="ac-products-filters-row">
          <div className="ac-search-field">
            <svg className="ac-search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" strokeLinecap="round" />
            </svg>
            <input className="ac-search-input" placeholder="Nom, ICE ou ville…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Rechercher clients" />
          </div>
        </div>
      </div>

      <div className="ac-panel ac-products-table-panel">
        <div className="ac-table-pager-bar">
          <span className="ac-table-pager-meta">{filtered.length} client{filtered.length === 1 ? '' : 's'} · 20 par page</span>
          <ListPager page={safePage} pageSize={PAGE_SIZE} total={filtered.length} onPageChange={setPage} />
        </div>
        <div className="table-wrap">
          <table className="data-dense ac-products-table">
            <thead>
              <tr>
                <th style={{ width: 40 }}>
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleAllFiltered}
                    aria-label="Tout sélectionner"
                  />
                </th>
                <th>Nom</th>
                <th>ICE</th>
                <th>Ville</th>
                <th>Solde</th>
                <th>Statut</th>
                <th>Téléphone</th>
                <th>E-mail</th>
                <th>TVA</th>
                <th>Crédit</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {paged.map((c) => (
                <tr key={c.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selected.has(c.id)}
                      onChange={() => toggleOne(c.id)}
                      aria-label={`Sélectionner ${c.name}`}
                    />
                  </td>
                  <td>
                    <span
                        className="party-name party-name-link"
                        role="button"
                        tabIndex={0}
                        title="Modifier"
                        onClick={() => openEdit(c)}
                        onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openEdit(c); } }}
                      >
                        <span translate="no">{c.name}</span>
                      </span>
                    {(c.ice || c.city) && <div className="party-sub">{[c.ice, c.city].filter(Boolean).join(' · ')}</div>}
                  </td>
                  <td>{c.ice || '—'}</td>
                  <td>{c.city || '—'}</td>
                  <td style={{ fontWeight: 600 }}>{Math.round(Number((c as any).balance_due || 0)).toLocaleString('fr-FR')} MAD</td>
                  <td>{Number((c as any).balance_due || 0) > 0.001
                    ? <span className="badge" style={{ background: 'var(--ac-ui-warn-bg, #fef3c7)', color: 'var(--ac-ui-warn-ink, #92400e)' }}>Solde dû</span>
                    : <span className="badge" style={{ background: 'var(--ac-ui-surface-2, #f1f5f9)', color: 'var(--ac-ui-ink-2, #334155)' }}>Soldé</span>}</td>
                  <td>{c.phone || '—'}</td>
                  <td>{c.email ? (
                    <span
                      className="party-email-link"
                      role="button"
                      tabIndex={0}
                      title="Écrire un e-mail"
                      onClick={() => setMailChoice({ email: c.email, name: c.name || '' })}
                      onKeyDown={(ev) => {
                        if (ev.key === 'Enter' || ev.key === ' ') {
                          ev.preventDefault();
                          setMailChoice({ email: c.email, name: c.name || '' });
                        }
                      }}
                    >
                      {c.email}
                    </span>
                  ) : '—'}</td>
                  <td>{c.tax_exempt ? <span className="badge" style={{ background: 'var(--ac-ui-surface-2, #f1f5f9)', color: 'var(--ac-ui-ink-2, #334155)' }}>Exonéré</span> : 'Assujetti'}</td>
                  <td>
                    <span className="mono-amt">{Number(c.credit_limit) > 0 ? Number(c.credit_limit).toLocaleString('fr-FR') : '∞'}</span>
                    {Number(c.credit_limit) > 0 && Number((c as any).balance_due || 0) > Number(c.credit_limit) && (
                      <span className="credit-pill danger" style={{ marginLeft: 6 }}>Dépassement</span>
                    )}
                    {Number(c.credit_limit) > 0 && Number((c as any).balance_due || 0) > 0 && Number((c as any).balance_due || 0) <= Number(c.credit_limit) && (
                      <span className="credit-pill warn" style={{ marginLeft: 6 }}>Encours</span>
                    )}
                    {Number(c.credit_limit) <= 0 && <span className="credit-pill muted" style={{ marginLeft: 6 }}>Illimité</span>}
                  </td>
                  <td className="row-actions-cell"><div className="row-actions">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => navigate(`/invoices?client=${c.id}&q=${encodeURIComponent(c.name || '')}`)}
                    >
                      <FileText size={14} aria-hidden="true" />
                      <span>Factures</span>
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setSitChoice({ id: c.id, name: c.name || '', ice: c.ice || '' })}
                    >
                      <BarChart3 size={14} aria-hidden="true" />
                      <span>Situation</span>
                    </button>
                    {deleteArmId === c.id ? (
                      <TimedUndoDelete iconOnly width="34px" autoStart deleteLabel="Supprimer" undoLabel="Annuler" initialSeconds={10}
                        onConfirm={() => { setDeleteArmId(null); openDelete([c.id]); }} />
                    ) : (
                      <TimedUndoDelete iconOnly width="34px" deleteLabel="Supprimer" undoLabel="Annuler" initialSeconds={10} onConfirm={() => { setDeleteArmId(null); openDelete([c.id]); }} />
                    )}
                  </div></td>
                </tr>
              ))}
              {!filtered.length && (
                <tr className="atlas-empty-row">
                  <td colSpan={11}>
                    <EmptyState
                      title="Aucun client"
                      description="Ajoutez vos acheteurs (ICE, contact, limite de crédit) pour facturer plus vite."
                      actionLabel="Ajouter mon premier client"
                      onAction={openCreate}
                      icon="user"
                    />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {show && (
        <FloatingPortal><div className="modal-overlay" onClick={() => { setShow(false); setEditId(null); setForm({ name: '', ice: '', if_number: '', address: '', city: '', phone: '', email: '', tax_exempt: false, credit_limit: 0 }); setModalError(''); wz.reset(); }}>
          <div className="modal step-wizard" role="dialog" aria-modal="true" aria-labelledby="client-wizard-title" onClick={(e) => e.stopPropagation()}>
            <WizardHeader eyebrow="FICHE CLIENT" title={editId ? 'Modifier le client' : 'Nouveau client'} titleId="client-wizard-title" wz={wz} steps={CLIENT_STEPS} />
            <div className="step-wizard__body">
            <WizardIntro step={CLIENT_STEPS[wz.step - 1]} />
            <StepBody active={wz.step === 1}>
            <div className="form-row"><label>Nom *</label>
              <input value={form.name} onChange={(e) => { setForm({ ...form, name: e.target.value }); if (modalError) setModalError(''); }} className={!form.name.trim() ? 'input-warn' : ''} />
              {!form.name.trim() && <span className="field-hint">Obligatoire</span>}</div>
            <div className="grid grid-2">
              <div className="form-row"><label>ICE</label>
                <input value={form.ice} onChange={(e) => { setForm({ ...form, ice: e.target.value }); if (modalError) setModalError(''); }} /></div>
              <div className="form-row"><label>IF</label>
                <input value={form.if_number} onChange={(e) => setForm({ ...form, if_number: e.target.value })} /></div>
            </div>
            </StepBody>
            <StepBody active={wz.step === 2}>
            <div className="form-row"><label>Adresse</label>
              <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></div>
            <div className="grid grid-2">
              <div className="form-row"><label>Ville</label>
                <input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></div>
              <div className="form-row"><label>Téléphone</label>
                <input value={form.phone} onChange={(e) => { setForm({ ...form, phone: e.target.value }); if (modalError) setModalError(''); }} /></div>
            </div>
            <div className="form-row"><label>E-mail</label>
              <input type="email" value={form.email} onChange={(e) => { setForm({ ...form, email: e.target.value }); if (modalError) setModalError(''); }} /></div>
            </StepBody>
            <StepBody active={wz.step === 3}>
            <div className="form-row">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={!!form.tax_exempt}
                  onChange={(e) => setForm({ ...form, tax_exempt: e.target.checked })}
                />
                Exonéré de TVA (tax exempt) — les factures/devis de ce client auront TVA à 0 %
              </label>
            </div>
            <div className="form-row">
              <label>Limite de crédit (0 = illimité)</label>
              <NumberField
                value={form.credit_limit}
                onValueChange={(n) => setForm({ ...form, credit_limit: n })}
                min={0}
                step="0.01"
                placeholder="Ex. 50000"
              />
              <small style={{ color: 'var(--muted)', fontSize: 12 }}>
                Plafond d&apos;encours (factures non soldées). Blocage à la création de facture et à la conversion devis→facture.
              </small>
            </div>
            </StepBody>
            <ModalFormError message={modalError} />
            </div>
            <WizardFoot
              wz={wz}
              title={editId ? 'Modifier le client' : 'Nouveau client'}
              stepLabel={CLIENT_STEPS[wz.step - 1].label}
              onCancel={() => { setShow(false); setEditId(null); setForm({ name: '', ice: '', if_number: '', address: '', city: '', phone: '', email: '', tax_exempt: false, credit_limit: 0 }); setModalError(''); wz.reset(); }}
              onBack={() => setModalError('')}
              onNext={() => {
                if (wz.step === 1) {
                  if (!form.name.trim()) { setModalError('Le nom du client est obligatoire.'); return false; }
                  const ice = form.ice.replace(/\s/g, '');
                  if (ice && !/^\d{15}$/.test(ice)) { setModalError('ICE : 15 chiffres (sans espaces).'); return false; }
                }
                if (wz.step === 2) {
                  if (form.email.trim() && !isEmail(form.email)) { setModalError('Adresse e-mail invalide.'); return false; }
                  const ph = form.phone.replace(/[\s.-]/g, '');
                  if (ph && ph.length < 8) { setModalError('Numéro de téléphone trop court.'); return false; }
                }
                setModalError('');
                return true;
              }}
              onSubmit={save}
              submitLabel={editId ? 'Enregistrer' : 'Créer le client'}
              saving={saving}
            />
          </div>
        </div></FloatingPortal>
      )}

      {pwOpen && pendingAction && (
        <PasswordConfirm
          open={pwOpen}
          title={pwTitle}
          description={pwDesc}
          confirmLabel="Confirmer"
          onCancel={() => { setPwOpen(false); setPendingAction(null); }}
          onConfirm={async (password) => { await pendingAction(password); }}
        />
      )}

      {mailChoice && (
        <FloatingPortal>
          <div className="modal-overlay" onClick={() => setMailChoice(null)}>
            <div className="modal" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
              <h2 style={{ marginTop: 0 }}>Envoyer un e-mail</h2>
              <p style={{ color: 'var(--muted)', fontSize: 14 }}>
                Ouvrir la composition vers <strong>{mailChoice.email}</strong>
                {mailChoice.name ? ` (${mailChoice.name})` : ''} ?
              </p>
              <div className="form-actions" style={{ gap: 8 }}>
                <button
                  type="button"
                  onClick={() => {
                    const email = mailChoice.email;
                    setMailChoice(null);
                    if (email) window.location.href = `mailto:${email}`;
                  }}
                ><FollowMail size={14} aria-hidden="true" />
                  Ouvrir le client mail
                </button>
                <button type="button" className="secondary" onClick={() => setMailChoice(null)}><SweepX size={14} aria-hidden="true" />
                  Annuler
                </button>
              </div>
            </div>
          </div>
        </FloatingPortal>
      )}

      {sitChoice && (
        <FloatingPortal>
          <div className="modal-overlay" onClick={() => setSitChoice(null)}>
            <div className="modal" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
              <h2 style={{ marginTop: 0 }}>Situation client</h2>
              <p style={{ color: 'var(--muted)', fontSize: 14 }}>
                {sitChoice.name} — quel rapport ouvrir ?
              </p>
              <div className="form-actions" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => {
                    openReport('/api/reports/client-situation', {
                      client_id: String(sitChoice.id),
                      name: sitChoice.name,
                      ice: sitChoice.ice,
                    });
                    setSitChoice(null);
                  }}
                ><TriageEye size={14} aria-hidden="true" />
                  Synthèse
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    openReport('/api/reports/client-situation', {
                      client_id: String(sitChoice.id),
                      name: sitChoice.name,
                      ice: sitChoice.ice,
                      detail: 'full',
                    });
                    setSitChoice(null);
                  }}
                ><TriageEye size={14} aria-hidden="true" />
                  Détail complet (produits)
                </button>
                <button type="button" className="secondary" onClick={() => setSitChoice(null)}><SweepX size={14} aria-hidden="true" />
                  Annuler
                </button>
              </div>
            </div>
          </div>
        </FloatingPortal>
      )}
    </div>
  );
}
