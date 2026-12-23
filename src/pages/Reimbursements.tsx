import DocumentActors from '../components/DocumentActors';
import TopPageActions from '../components/TopPageActions';
import { FileDown, Mail, RotateCcw } from 'lucide-react';
import { TimedUndoDelete } from '../components/ui';
import { RowActionsMenu } from '../components/ui/RowActionsMenu';
import ListPager from '../components/ui/ListPager';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { openPrintDoc } from '../lib/reports';
import SaveFeedback from '../components/SaveFeedback';
import EmptyState from '../components/EmptyState';
import RefreshIconButton from '../components/RefreshIconButton';
import PageSkeleton from '../components/PageSkeleton';
import RemboursementModal from '../components/RemboursementModal';
import PasswordConfirm from '../components/PasswordConfirm';
import { useUi } from '../components/AppDialogs';
import { statusFr, statusBadgeClass } from '../lib/labels';
import { fmtMoney } from '../lib/money';

function isRemboursement(inv: any) {
  const kind = String(inv.doc_kind || '').toLowerCase();
  const st = String(inv.status || '').toLowerCase();
  const num = String(inv.number || '');
  return kind === 'remboursement' || st === 'remboursement' || num.startsWith('WR');
}

export default function Reimbursements() {
  const { confirm } = useUi();
  const [list, setList] = useState<any[]>([]);
  const [sourceNumbers, setSourceNumbers] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 20;
  useEffect(() => { setPage(0); }, [search]);
  const [saveMsg, setSaveMsg] = useState('');
  const [saveMsgType, setSaveMsgType] = useState<'success' | 'error'>('success');
  const [showCreate, setShowCreate] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<number | null>(null);

  const flash = (msg: string, type: 'success' | 'error' = 'success') => {
    setSaveMsg(msg);
    setSaveMsgType(type);
    setTimeout(() => setSaveMsg(''), 4500);
  };

  const load = (soft = false) => {
    if (soft) setRefreshing(true);
    else setLoading(true);
    Promise.all([
      api.getInvoices('remboursement', { kind: 'all' }).catch(() => ({ data: [] })),
      api.getInvoices(undefined, { kind: 'all' }).catch(() => ({ data: [] })),
    ])
      .then(([byStatus, all]) => {
        const merged = [...(byStatus.data || []), ...(all.data || [])];
        const map = new Map<number, any>();
        const numbers: Record<number, string> = {};
        for (const inv of merged) if (inv?.id != null && inv.number) numbers[inv.id] = String(inv.number);
        setSourceNumbers(numbers);
        for (const inv of merged) {
          if (inv?.id != null && isRemboursement(inv)) map.set(inv.id, inv);
        }
        setList(
          Array.from(map.values()).sort((a, b) =>
            String(b.issue_date || '').localeCompare(String(a.issue_date || '')),
          ),
        );
      })
      .catch((e: any) => flash(e?.message || 'Chargement impossible', 'error'))
      .finally(() => {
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
    load();
  }, []);

  const filtered = list.filter((inv) => {
    if (!search.trim()) return true;
    const s = search.trim().toLowerCase();
    return (
      String(inv.number || '').toLowerCase().includes(s) ||
      String(inv.client_name || '').toLowerCase().includes(s) ||
      String(inv.notes || '').toLowerCase().includes(s)
    );
  });
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const paged = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const printDoc = (id: number) => openPrintDoc(`/api/invoices/${id}/print`);

  const sendEmail = async (inv: any) => {
    const to = String(inv.client_email || '').trim();
    if (!to) {
      flash('Aucune adresse e-mail client sur ce document.', 'error');
      return;
    }
    try {
      await api.sendInvoiceEmail(inv.id, to);
      flash(`E-mail envoyé à ${to} (PDF inclus).`);
    } catch (e: any) {
      flash(e?.message || 'Envoi impossible', 'error');
    }
  };

  const requestDeleteWr = async (inv: any) => {
    const ok = await confirm({
      title: `Supprimer ${inv.number || 'cet avoir WR'} ?`,
      message:
        'La suppression annule le remboursement :\n' +
        '• stock re-déduit pour les articles remis en stock\n' +
        '• crédit retiré de la facture d’origine (si elle existe encore)\n' +
        '• sortie de caisse / solde annulée (argent rétabli)\n\n' +
        'Cette action est définitive.',
      confirmLabel: 'Continuer',
      cancelLabel: 'Retour',
    });
    if (!ok) return;
    setPendingDeleteId(inv.id);
    setPwOpen(true);
  };

  const confirmDeleteWr = async (password: string) => {
    if (pendingDeleteId == null) return;
    try {
      const res: any = await api.deleteInvoice(pendingDeleteId, password);
      flash(res?.message || 'Avoir WR supprimé — stock et solde rétabli.');
      setPwOpen(false);
      setPendingDeleteId(null);
      load(true);
    } catch (e: any) {
      flash(e?.message || 'Suppression refusée', 'error');
      throw e;
    }
  };

  if (loading) return <div><PageSkeleton variant="table-only" /></div>;

  return (
    <div>
      <div className="page-header dock-page-header">
        <h1 className="sr-only">Remboursements</h1>
        <TopPageActions>
          <RefreshIconButton onClick={() => load(true)} loading={refreshing} />
          <button type="button" title="Remboursement (WR)" onClick={() => setShowCreate(true)}>
            <RotateCcw size={16} aria-hidden="true" />
            <span className="tpa-label">Remboursement (WR)</span>
          </button>
        </TopPageActions>
      </div>

      <SaveFeedback message={saveMsg} type={saveMsgType} />

      <div className="ac-panel ac-products-filters">
        <div className="ac-products-filters-row">
          <div className="ac-search-field">
            <input
              className="ac-search-input"
              type="search"
              placeholder="Rechercher n°, client…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Rechercher remboursements"
            />
          </div>
        </div>
      </div>

      <div className="ac-panel ac-products-table-panel">
        <div className="ac-table-pager-bar">
          <span className="ac-table-pager-meta">{filtered.length} remboursement{filtered.length === 1 ? '' : 's'} · 20 par page</span>
          <ListPager page={safePage} pageSize={PAGE_SIZE} total={filtered.length} onPageChange={setPage} />
        </div>
        <div className="table-wrap">
          <table className="data-dense ac-products-table">
            <thead>
              <tr>
                <th>N°</th>
                <th>Client</th>
                <th>Date</th>
                <th>Statut</th>
                <th style={{ textAlign: 'right' }}>Total</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {paged.map((inv) => (
                <tr key={inv.id}>
                  <td>
                    <Link to={`/invoices/${inv.id}`} className="ac-number-link" title="Ouvrir le remboursement"><strong>{inv.number}</strong></Link>
          <DocumentActors document={inv} />
                    {inv.refund_of_invoice_id ? (
                      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                        Source :{' '}
                        <Link to={`/invoices/${inv.refund_of_invoice_id}`} style={{ color: 'inherit' }} title="Ouvrir la facture d’origine">
                          {sourceNumbers[inv.refund_of_invoice_id] || `#${inv.refund_of_invoice_id}`}
                        </Link>
                      </div>
                    ) : null}
                  </td>
                  <td>{inv.client_name || '—'}</td>
                  <td>{inv.issue_date || '—'}</td>
                  <td>
                    <span className={`badge ${statusBadgeClass(inv.status)}`}>
                      {statusFr(inv.status)}
                    </span>
                  </td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }}>
                    {fmtMoney(Number(inv.total || 0), 'MAD')}
                  </td>
                  <td className="row-actions-cell">
                    <div className="row-actions">
                      <button
                        type="button"
                        className="secondary"
                        title="Télécharger le PDF"
                        aria-label={`PDF du remboursement ${inv.number || ''}`.trim()}
                        data-tooltip="PDF"
                        onClick={() => printDoc(inv.id)}
                      >
                        <FileDown size={14} aria-hidden="true" />
                      </button>
                      <TimedUndoDelete iconOnly width="34px"
                        deleteLabel="Supprimer"
                        undoLabel="Annuler"
                        initialSeconds={10}
                        onConfirm={() => requestDeleteWr(inv)}
                      />
                      <RowActionsMenu label={`Plus d’actions pour le remboursement ${inv.number || ''}`.trim()} actions={[
                        { key: 'details', label: 'Voir détails', icon: <FileDown size={15} />, onSelect: () => printDoc(inv.id) },
                        { key: 'email', label: 'E-mail', icon: <Mail size={15} />, onSelect: () => sendEmail(inv) },
                      ]} />
                    </div>
                  </td>
                </tr>
              ))}
              {!filtered.length && (
                <tr>
                  <td colSpan={6}>
                    <EmptyState
                      title="Aucun remboursement"
                      description="Créez un avoir WR via le bouton « Remboursement (WR) »."
                    />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <RemboursementModal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        onCreated={() => load(true)}
      />

      {pwOpen && pendingDeleteId != null && (
        <PasswordConfirm
          open={pwOpen}
          title="Supprimer l’avoir WR"
          description="Confirmez la suppression et le rétablissement du stock / solde. Cette action est définitive."
          confirmLabel="Supprimer définitivement"
          onCancel={() => { setPwOpen(false); setPendingDeleteId(null); }}
          onConfirm={confirmDeleteWr}
        />
      )}
    </div>
  );
}
