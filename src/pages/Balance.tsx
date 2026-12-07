import TopPageActions from '../components/TopPageActions';
import DatePicker, { MonthPicker } from '../components/DatePicker';
import { useWizard, StepBody, WizardFoot, WizardHeader, WizardIntro, type WizardStepDef } from '../components/ui/FormWizard';
import { lazy, Suspense, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { api } from '../api';
import SaveFeedback from '../components/SaveFeedback';
import PasswordConfirm from '../components/PasswordConfirm';
import { openReport } from '../lib/reports';
import { downloadExport } from '../lib/export';
import { useUi } from '../components/AppDialogs';
import NumberField from '../components/NumberField';
import EmptyState from '../components/EmptyState';
import { validateBalanceEntry } from '../lib/formValidate';
import RefreshIconButton from '../components/RefreshIconButton';
import { FloatingPortal } from '../components/FloatingPortal';
import { ModalFormError } from '../components/ModalFormFeedback';
import { formatCompactNum } from '../components/DashboardCharts';
import { ListPager } from '../components/ui/ListPager';
import { TimedUndoDelete } from '../components/ui/TimedUndoDelete';
import {
  ShoppingBag, Truck, Fuel, Building2, Wrench, Users, Receipt,
  ArrowDownLeft, ArrowUpRight, ArrowUpFromLine, PiggyBank, Wallet, Package,
  FileText, FileSpreadsheet, Files, UserCheck, X, ChevronRight,
} from 'lucide-react';
import PageSkeleton from '../components/PageSkeleton';
import { MetricSpark, MetricTrend } from '../components/MetricSpark';
import Select from '../components/ui/Select';
import { intlLocale, useLang } from '../i18n/core';

const BankStatementPreview = lazy(() => import('../components/BankStatementPreview'));

const BALANCE_STEPS: readonly WizardStepDef[] = [
  { id: 'type', label: 'Type & libellé', hint: 'Catégorie et description de l’écriture.' },
  { id: 'amount', label: 'Montant & paiement', hint: 'Montant, date, mode de paiement et notes.' },
];

const EXPENSE_CATEGORIES = [
  'Fournitures de bureau', 'Équipement', 'Électronique', 'Loyer',
  'Charges (eau, électricité, telecom)', 'Transport de marchandises', 'Transport personnel',
  'Carburant', 'Marketing & publicité', 'Maintenance & réparations',
  'Salaires & charges sociales', 'CNSS / AMO',
  'TVA déductible', 'Impôt sur les sociétés (IS)', 'Impôt sur le revenu (IR)',
  'Taxe professionnelle', 'Droits de douane', 'Honoraires (expert-comptable, avocat)',
  'Assurances', 'Matière première', 'Emballage & logistique', 'Formation', 'Autre charge déductible',
];
const INCOME_CATEGORIES = [
  'Vente divers', 'Prestation de service', 'Remboursement', 'Subvention', 'Intérêts', 'Autre recette',
];
const OWNER_DRAW_CATEGORIES = ['Prélèvement personnel', 'Dividende', 'Remboursement associé', 'Autre prélèvement'];
const OWNER_CONTRIB_CATEGORIES = ['Apport en capital', 'Apport en compte courant', 'Autre apport'];


function BalanceMiniBars({ title, rows }: { title: string; rows: { label: string; value: number; tone?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value)));
  return (
    <div className="ac-panel balance-chart-card balance-page">
      <h3 className="balance-chart-title">{title}</h3>
      <div className="balance-chart-bars">
        {rows.length === 0 ? (
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>Aucune donnée</p>
        ) : (
          rows.map((r) => (
            <div key={r.label} className="balance-chart-row">
              <span className="balance-chart-label" title={r.label}>{r.label}</span>
              <div className="balance-chart-track">
                <div
                  className="balance-chart-fill"
                  style={{
                    width: `${Math.min(100, (Math.abs(r.value) / max) * 100)}%`,
                    background: r.tone || 'var(--ac-chart-ink, #0f172a)',
                    ['--balance-bar' as string]: r.tone || 'var(--ac-chart-ink, #0f172a)',
                  } as CSSProperties}
                />
              </div>
              <span className="balance-chart-val" title={Math.round(r.value).toLocaleString('fr-FR')}>
                {formatCompactNum(r.value, '', 100_000)}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

type EntryType = 'expense' | 'income' | 'owner_draw' | 'owner_contrib';

const TYPE_META: Record<EntryType, { label: string; direction: 'in' | 'out'; badge: string }> = {
  expense: { label: 'Dépense', direction: 'out', badge: 'danger' },
  income: { label: 'Recette', direction: 'in', badge: 'success' },
  owner_draw: { label: 'Prélèvement propriétaire', direction: 'out', badge: 'warning' },
  owner_contrib: { label: 'Apport propriétaire', direction: 'in', badge: 'info' },
};


function txIcon(type: EntryType, category?: string) {
  const c = (category || '').toLowerCase();
  if (type === 'income' || type === 'owner_contrib') return ArrowDownLeft;
  if (type === 'owner_draw') return ArrowUpRight;
  if (/carburant|fuel|essence/.test(c)) return Fuel;
  if (/transport|livraison/.test(c)) return Truck;
  if (/loyer|local|entrepôt|entrepot/.test(c)) return Building2;
  if (/salaire|cnss|personnel/.test(c)) return Users;
  if (/maintenance|réparation|reparation/.test(c)) return Wrench;
  if (/fourniture|équipement|electron|électr|matière|matiere/.test(c)) return Package;
  if (/taxe|impôt|impot|tva|douane/.test(c)) return Receipt;
  if (/marketing|publicit/.test(c)) return ShoppingBag;
  return Wallet;
}

function formatTxDate(d: string, locale: string) {
  if (!d) return '—';
  try {
    const dt = new Date(d.length === 10 ? d + 'T12:00:00' : d);
    if (Number.isNaN(dt.getTime())) return d;
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startY = new Date(startToday); startY.setDate(startY.getDate() - 1);
    if (dt >= startToday) return `Aujourd'hui`;
    if (dt >= startY) return 'Hier';
    return dt.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  } catch {
    return d;
  }
}

function catsFor(t: EntryType) {
  if (t === 'income') return INCOME_CATEGORIES;
  if (t === 'owner_draw') return OWNER_DRAW_CATEGORIES;
  if (t === 'owner_contrib') return OWNER_CONTRIB_CATEGORIES;
  return EXPENSE_CATEGORIES;
}

function isCash(method?: string) {
  return !method || method === 'cash';
}

/** v262.1 — human-readable French label for the selected report period. */
const REPORT_MONTHS_FR = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
];
const REPORT_RELATIVE_LABELS_FR: Record<string, string> = {
  month: 'Ce mois',
  '3m': '3 derniers mois',
  '6m': '6 derniers mois',
  '9m': '9 derniers mois',
  '12m': '12 derniers mois',
  '24m': '24 derniers mois (2 ans)',
  '36m': '36 derniers mois (3 ans)',
  '48m': '48 derniers mois (4 ans)',
  year: 'Année civile',
};
export function reportPeriodLabel(period: string): string {
  const m = String(period || '').match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (m) return `${REPORT_MONTHS_FR[Number(m[2]) - 1]} ${m[1]}`;
  return REPORT_RELATIVE_LABELS_FR[period] || 'Ce mois';
}
/** Current calendar month (YYYY-MM) — anchor shown for relative periods. */
function currentMonthYmd(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}
/** The month the report bar's date field displays: the chosen month, or the
 *  anchor month of the active relative window (never empty dashes). */
export function reportPeriodMonthValue(period: string): string {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(period) ? period : currentMonthYmd();
}

/** Whitelisted persisted values only — never trust storage blindly. */
const REPORT_PERIOD_STORAGE_KEY = 'atlas-report-period';
function readStoredReportPeriod(): string {
  try {
    const v = String(localStorage.getItem(REPORT_PERIOD_STORAGE_KEY) || '');
    return /^(\d{4}-(0[1-9]|1[0-2])|month|3m|6m|9m|12m|24m|36m|48m|year)$/.test(v) ? v : 'month';
  } catch {
    return 'month';
  }
}

export default function Balance() {
  const lang = useLang();
  const { confirm, prompt } = useUi();
  const [expenses, setExpenses] = useState<any[]>([]);
  const [dashboard, setDashboard] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const [pwTitle, setPwTitle] = useState('');
  const [pwDesc, setPwDesc] = useState('');
  const [pendingAction, setPendingAction] = useState<null | ((password: string) => Promise<void>)>(null);
  const [reconcile, setReconcile] = useState<any>(null);
  const [showBankPreview, setShowBankPreview] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const wz = useWizard(2);
  const [entryType, setEntryType] = useState<EntryType>('expense');
  const [category, setCategory] = useState(EXPENSE_CATEGORIES[0]);
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [expenseDate, setExpenseDate] = useState(new Date().toISOString().slice(0, 10));
  const [vendorName, setVendorName] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [modalError, setModalError] = useState('');
  const [saveMsg, setSaveMsg] = useState('');
  const [saveMsgType, setSaveMsgType] = useState<'success' | 'error'>('success');
  const [txPage, setTxPage] = useState(0);
  const [showReportsDialog, setShowReportsDialog] = useState(false);
  const [txQuery, setTxQuery] = useState('');
  const [filterType, setFilterType] = useState<'all' | EntryType>('all');
  const [reportPeriod, setReportPeriod] = useState<string>(readStoredReportPeriod);
  // v262.1 — the chosen month/period stays visible on the bar across refreshes
  const changeReportPeriod = (v: string) => {
    const next = /^(\d{4}-(0[1-9]|1[0-2])|month|3m|6m|9m|12m|24m|36m|48m|year)$/.test(v) ? v : 'month';
    setReportPeriod(next);
    try { localStorage.setItem(REPORT_PERIOD_STORAGE_KEY, next); } catch { /* private mode */ }
  };

  const flash = (msg: string, type: 'success' | 'error' = 'success') => {
    setSaveMsg(msg); setSaveMsgType(type);
    setTimeout(() => setSaveMsg(''), 4500);
  };

  const load = (soft = false) => {
    if (soft) setRefreshing(true);
    else setLoading(true);
    setLoadError('');
    Promise.all([api.getExpenses(), api.getDashboard()])
      .then(([e, d]) => { setExpenses(e.data); setDashboard(d.data); })
      .catch(() => setLoadError('Impossible de charger la balance. Vérifiez votre connexion puis réessayez.'))
      .finally(() => {
        setLoading(false);
        setRefreshing(false);
      });
  };
  useEffect(() => { load(); }, []);

  const openNew = (type: EntryType) => {
    setEntryType(type);
    setCategory(catsFor(type)[0]);
    setDescription(''); setAmount(0); setVendorName(''); setNotes('');
    setExpenseDate(new Date().toISOString().slice(0, 10));
    setPaymentMethod('cash');
    setModalError(''); wz.reset(); setShowModal(true);
  };

  const create = async () => {
    const fe = validateBalanceEntry({ description, amount }); setFieldErrors(fe); if (Object.keys(fe).length) return; // erreurs affichées sous chaque champ
    setModalError('');
    setSaving(true);
    try {
      await api.createExpense({
        category, description, amount, payment_method: paymentMethod,
        expense_date: expenseDate, vendor_name: vendorName, notes,
        entry_type: entryType,
      });
      setShowModal(false);
      flash(TYPE_META[entryType].label + ' enregistré(e).');
      load(true);
    } catch (e: any) { setModalError(e?.message || 'Enregistrement impossible'); } finally { setSaving(false); }
  };

  const remove = async (id: number) => {
    let disclaimer = 'Supprimer cette écriture ? Le solde sera recalculé.';
    let doCascade = false;
    try {
      const links = await api.getExpenseLinks(id);
      if (links.data?.disclaimer || links.data?.invoice || (links.data?.receipts || []).length) {
        const inv = links.data.invoice ? `facture ${links.data.invoice.number}` : null;
        const recs = (links.data.receipts || []).map((r: any) => r.number).join(', ');
        disclaimer =
          `Cette écriture est liée${inv ? ' à la ' + inv : ''}${recs ? (inv ? ' et ' : ' au ') + 'reçu(s) ' + recs : ''}.\n` +
          `Les écritures liées peuvent être supprimées en cascade.`;
        // Ask cascade BEFORE password so dialogs never stack
        doCascade = await confirm({
          title: 'Suppression liée',
          message: 'Supprimer aussi la facture / les reçus liés ?\nOui = cascade (tout), Non = solde uniquement.',
          confirmLabel: 'Tout supprimer',
          cancelLabel: 'Solde uniquement',
          danger: true,
        });
      }
    } catch { /* ignore */ }

    setPwTitle('Supprimer l\'écriture de solde');
    setPwDesc(disclaimer);
    setPendingAction(() => async (password: string) => {
      await api.deleteExpense(id, password, doCascade);
      flash(doCascade ? 'Écriture et éléments liés supprimés.' : 'Écriture solde supprimée.');
      setPwOpen(false); setPendingAction(null);
      load(true);
      loadReconcile();
    });
    setPwOpen(true);
  };

  const loadReconcile = () => {
    api.getLedgerReconcile().then((r) => setReconcile(r.data)).catch(() => setReconcile(null));
  };

  useEffect(() => { loadReconcile(); }, []);

  const fixReceipts = () => {
    setPwTitle('Créer les reçus manquants');
    setPwDesc('Génère un reçu pour chaque facture payée qui n\'en a pas encore.');
    setPendingAction(() => async (password: string) => {
      const res: any = await api.fixMissingReceipts(password);
      flash(res.message || 'Reçus générés.');
      setPwOpen(false); setPendingAction(null);
      loadReconcile();
    });
    setPwOpen(true);
  };

  const fmt = (n: number) =>
    Math.round(Number(n || 0)).toLocaleString('fr-FR');
  const cur = dashboard?.currency || 'MAD';

  const stats = useMemo(() => {
    let cashIn = 0, cashOut = 0, bankIn = 0, bankOut = 0;
    let income = 0, expense = 0, ownerDraw = 0, ownerContrib = 0;
    for (const e of expenses) {
      const t = (e.entry_type || 'expense') as EntryType;
      const amt = Number(e.amount || 0);
      const cash = isCash(e.payment_method);
      const isIn = t === 'income' || t === 'owner_contrib';
      if (t === 'income') income += amt;
      else if (t === 'owner_draw') ownerDraw += amt;
      else if (t === 'owner_contrib') ownerContrib += amt;
      else expense += amt;
      if (isIn) {
        if (cash) cashIn += amt; else bankIn += amt;
      } else {
        if (cash) cashOut += amt; else bankOut += amt;
      }
    }
    return { cashIn, cashOut, bankIn, bankOut, income, expense, ownerDraw, ownerContrib };
  }, [expenses]);

  const rows = expenses
    .filter((e) => {
      const t = (e.entry_type || 'expense') as EntryType;
      if (filterType !== 'all' && filterType !== t) return false;
      if (txQuery.trim()) {
        const q = txQuery.trim().toLowerCase();
        const hay = `${e.description || e.label || ''} ${e.category || ''} ${e.entry_type || ''} ${e.vendor_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .map((e) => {
      const t = (e.entry_type || 'expense') as EntryType;
      return {
        id: e.id,
        date: e.expense_date,
        type: t,
        label: e.description,
        category: e.category,
        amount: Number(e.amount),
        method: e.payment_method,
        direction: TYPE_META[t]?.direction || 'out',
        createdBy: typeof e.created_by === 'string' && e.created_by.trim() ? e.created_by.trim() : '',
      };
    })
    .sort((a, b) => (a.date < b.date ? 1 : -1));

  const TX_PAGE = 50;
  const sortedRows = rows;
  const pagedRows = sortedRows.slice(txPage * TX_PAGE, txPage * TX_PAGE + TX_PAGE);

  const byCategoryChart = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of expenses) {
      const tpe = (e as any).entry_type || 'expense';
      if (tpe !== 'expense' && tpe !== 'owner_draw') continue;
      const cat = String((e as any).category || 'Autre');
      map.set(cat, (map.get(cat) || 0) + Number((e as any).amount || 0));
    }
    return [...map.entries()]
      .map(([label, value]) => ({ label, value, tone: 'var(--ac-chart-slate, #64748b)' }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);
  }, [expenses]);

  const byTypeChart = useMemo(() => {
    const map: Record<string, number> = { expense: 0, income: 0, owner_draw: 0, owner_contrib: 0 };
    for (const e of expenses) {
      const tpe = ((e as any).entry_type || 'expense') as string;
      if (map[tpe] !== undefined) map[tpe] += Number((e as any).amount || 0);
    }
    return [
      { label: 'Dépenses', value: map.expense, tone: 'var(--ac-chart-red, #ef4444)' },
      { label: 'Recettes', value: map.income, tone: 'var(--ac-chart-blue, #2563eb)' },
      { label: 'Prélèvements', value: map.owner_draw, tone: 'var(--ac-chart-amber-bright, #f59e0b)' },
      { label: 'Apports', value: map.owner_contrib, tone: 'var(--ac-chart-green, #10b981)' },
    ];
  }, [expenses]);

  if (loading)
    return (
      <div className="atlas-page ac-dash balance-page">
        <PageSkeleton variant="balance" />
      </div>
    );

  if (loadError && !dashboard) return (
    <div className="atlas-page balance-page" role="alert">
      <p>{loadError}</p><button type="button" onClick={() => load()}>Réessayer</button>
    </div>
  );

  const balance = Number(dashboard?.currentBalance || 0);
  const moneyIn = Number(dashboard?.salesReceived || 0) + Number(dashboard?.otherIncomeTotal || 0) + Number(dashboard?.ownerContribTotal || 0);
  const moneyOut = Number(dashboard?.purchasesPaid || 0) + Number(dashboard?.expensesTotal || 0) + Number(dashboard?.ownerDrawTotal || 0);

  return (
    <div className="atlas-page ac-dash balance-page">
      <div className="page-header dock-page-header">
        <h1 className="sr-only">Solde &amp; mouvements</h1>
        <TopPageActions>
          <RefreshIconButton onClick={() => load(true)} loading={refreshing} />
          <button className="secondary" title="Recette" onClick={() => openNew('income')}><ArrowDownLeft size={16} aria-hidden="true" /><span className="tpa-label">Recette</span></button>
          <button className="secondary" title="Apport" onClick={() => openNew('owner_contrib')}><PiggyBank size={16} aria-hidden="true" /><span className="tpa-label">Apport</span></button>
          <button className="secondary" title="Prélèvement" onClick={() => openNew('owner_draw')}><ArrowUpFromLine size={16} aria-hidden="true" /><span className="tpa-label">Prélèvement</span></button>
          <button title="Dépense" onClick={() => openNew('expense')}><ArrowUpRight size={16} aria-hidden="true" /><span className="tpa-label">Dépense</span></button>
        </TopPageActions>
      </div>

      {loadError && <p role="alert">{loadError}</p>}
      <SaveFeedback message={saveMsg} type={saveMsgType} />

      <div className="ac-dash-hero ac-dash-hero--compact" style={{ padding: '0', marginBottom: 14, justifyContent: 'flex-end' }}>
        <div className="ac-dash-hero-row" style={{ width: '100%', justifyContent: 'flex-end' }}>
          <div className="ac-dash-hero-side" style={{ marginLeft: 'auto', maxWidth: '100%' }}>
            <button
              type="button"
              className="secondary bal-reports-trigger"
              onClick={() => setShowReportsDialog(true)}
            >
              <span className="bal-reports-trigger-main">
                <FileText size={18} aria-hidden="true" />
                <span>
                  <strong>Rapports PDF &amp; exports</strong>
                  <small>Période : {reportPeriodLabel(reportPeriod)} · Solde, Stock, Créances, Dettes, Paie, CSV</small>
                </span>
              </span>
              <span className="bal-reports-trigger-cta">
                <span>Ouvrir</span>
                <ChevronRight size={16} aria-hidden="true" />
              </span>
            </button>
          </div>
        </div>
      </div>

      <section className="ac-metric-grid" aria-label="Indicateurs de trésorerie">
        <article className="ac-metric">
          <span className="ac-metric-label">Solde actuel</span>
          <strong className="ac-metric-val">
            {balance.toLocaleString('fr-FR', { maximumFractionDigits: 0 })} {cur}
          <MetricTrend k="balance" /></strong>
          <span className="ac-metric-meta">Caisse &amp; banque</span>
          <MetricSpark k="balance" unit="money" />
        </article>
        <article className="ac-metric">
          <span className="ac-metric-label">Entrées</span>
          <strong className="ac-metric-val">
            {moneyIn.toLocaleString('fr-FR', { minimumFractionDigits: 0 })} {cur}
          <MetricTrend k="money_in" /></strong>
          <span className="ac-metric-meta">Ventes + recettes + apports</span>
          <MetricSpark k="money_in" unit="money" />
        </article>
        <article className="ac-metric">
          <span className="ac-metric-label">Sorties</span>
          <strong className="ac-metric-val">
            {moneyOut.toLocaleString('fr-FR', { minimumFractionDigits: 0 })} {cur}
          <MetricTrend k="money_out" invert /></strong>
          <span className="ac-metric-meta">Achats + dépenses + prélèvements</span>
          <MetricSpark k="money_out" invert unit="money" />
        </article>
        <article className="ac-metric">
          <span className="ac-metric-label">Flux net</span>
          <strong className="ac-metric-val">
            {(moneyIn - moneyOut).toLocaleString('fr-FR', { minimumFractionDigits: 0 })} {cur}
          <MetricTrend k="net_flow" /></strong>
          <span className="ac-metric-meta">Entrées − sorties</span>
          <MetricSpark k="net_flow" unit="money" />
        </article>
      </section>

      <div className="ac-bento-grid-2">
        <BalanceMiniBars title="Sorties par catégorie" rows={byCategoryChart} />
        <BalanceMiniBars title="Répartition par type" rows={byTypeChart} />
      </div>
      <div className="ac-bento-grid-2">
        <BalanceMiniBars
          title="Entrées (recettes + apports)"
          rows={byTypeChart.filter((r) => r.label === 'Recettes' || r.label === 'Apports')}
        />
        <BalanceMiniBars
          title="Sorties (dépenses + prélèvements)"
          rows={byTypeChart.filter((r) => r.label === 'Dépenses' || r.label === 'Prélèvements')}
        />
      </div>

      <section className="ac-panel" style={{ marginBottom: 14 }}>
        <h2>Relevé bancaire</h2>
        <p>Comparer un fichier local aux écritures bancaires chargées.</p>
        <button type="button" className="secondary" aria-expanded={showBankPreview} onClick={() => setShowBankPreview(value => !value)}>{showBankPreview ? 'Fermer l’aperçu' : 'Comparer un relevé'}</button>
        {showBankPreview && <Suspense fallback={<p role="status">Chargement…</p>}><BankStatementPreview expenses={expenses} currency={cur} /></Suspense>}
      </section>

      {reconcile && (
        <section className="ac-panel" style={{ marginBottom: 14, padding: 0, overflow: 'hidden' }}>
          <div
            className="balance-reconcile-head"
            style={{
              padding: '16px 20px',
              background: reconcile.summary?.ok ? 'transparent' : 'rgba(239, 68, 68, 0.06)',
              borderBottom: '1px solid var(--line, #e8eaef)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <div>
              <strong style={{ fontSize: 15, color: 'var(--ink, #0f172a)' }}>Rapprochement comptable</strong>
              <p
                style={{
                  fontSize: 13,
                  margin: '4px 0 0',
                  color: reconcile.summary?.ok ? 'var(--muted, #71717a)' : '#b91c1c',
                }}
              >
                {reconcile.summary?.ok ? 'Solde et paiements cohérents' : (reconcile.summary?.message || 'Écarts détectés')}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className={`ac-status-pill ${reconcile.summary?.ok ? 'is-ok' : 'is-warn'}`}>
                {reconcile.summary?.ok ? 'Cohérent' : 'Écarts'}
              </span>
              <RefreshIconButton onClick={loadReconcile} />
              {(reconcile.paid_without_receipt || []).length > 0 && (
                <button type="button" style={{ fontSize: 12 }} onClick={fixReceipts}>
                  Générer {reconcile.paid_without_receipt.length} reçu(s)
                </button>
              )}
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 0 }}>
            {[
              { label: 'Paiements factures', value: reconcile.payments_count, warn: false },
              { label: 'Encaissements solde', value: reconcile.ledger_income_count, warn: false },
              { label: 'Reçus', value: reconcile.receipts_count, warn: false },
              { label: 'Paiements sans solde', value: (reconcile.unmatched_payments || []).length, warn: true },
              { label: 'Solde orphelin', value: (reconcile.orphan_ledger || []).length, warn: true },
              { label: 'Payées sans reçu', value: (reconcile.paid_without_receipt || []).length, warn: true },
            ].map((c) => (
              <div key={c.label} style={{ padding: '14px 16px', borderRight: '1px solid var(--line)', borderBottom: '1px solid var(--line)' }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{c.label}</div>
                <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4, color: c.warn && Number(c.value) > 0 ? 'var(--bad, #dc2626)' : 'inherit' }}>
                  {c.value ?? 0}
                </div>
              </div>
            ))}
          </div>
          {(reconcile.unmatched_payments || []).length > 0 && (
            <div style={{ padding: '12px 16px', fontSize: 12, color: 'var(--muted)' }}>
              Ex. paiements sans écriture solde : {(reconcile.unmatched_payments || []).slice(0, 3).map((p: any) => p.invoice_number || p.invoice_id).join(', ')}
              {(reconcile.unmatched_payments || []).length > 3 ? '…' : ''}
            </div>
          )}
        </section>
      )}

      {showReportsDialog && (
        <FloatingPortal>
          <div className="modal-overlay" onClick={() => setShowReportsDialog(false)}>
            <div
              className="modal bal-reports-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="bal-reports-title"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="modal-x"
                aria-label="Fermer"
                onClick={() => setShowReportsDialog(false)}
              >
                <X size={18} aria-hidden="true" />
              </button>
              <div className="bal-reports-modal-head">
                <div>
                  <span className="bal-reports-eyebrow">RAPPORTS &amp; EXPORTS</span>
                  <h2 id="bal-reports-title">Rapports PDF &amp; exports</h2>
                </div>
              </div>

              <div className="bal-reports-period-row">
                <label className="bal-reports-field">
                  <span>Période</span>
                  <Select value={reportPeriod} onChange={(e) => changeReportPeriod(e.target.value)}>
                    {/^\d{4}-(0[1-9]|1[0-2])$/.test(reportPeriod) && (
                      <option value={reportPeriod}>Mois : {reportPeriodLabel(reportPeriod)}</option>
                    )}
                    <option value="month">Ce mois</option>
                    <option value="3m">3 mois</option>
                    <option value="6m">6 mois</option>
                    <option value="9m">9 mois</option>
                    <option value="12m">12 mois</option>
                    <option value="24m">2 ans</option>
                    <option value="36m">3 ans</option>
                    <option value="48m">4 ans</option>
                    <option value="year">Année civile</option>
                  </Select>
                </label>
                <label className="bal-reports-field">
                  <span>Mois précis</span>
                  <MonthPicker
                    aria-label="Choisir un mois précis"
                    value={reportPeriodMonthValue(reportPeriod)}
                    onChange={(v) => changeReportPeriod(v || 'month')}
                  />
                </label>
                <div className="bal-reports-active-period" aria-live="polite">
                  Période active : <strong>{reportPeriodLabel(reportPeriod)}</strong>
                </div>
              </div>

              <div className="bal-reports-grid">
                <button type="button" className="secondary" onClick={() => openReport('/api/reports/balance', { period: reportPeriod })}>
                  <Wallet size={16} aria-hidden="true" />
                  <span>Solde &amp; mouvements</span>
                </button>
                <button type="button" className="secondary" onClick={() => openReport('/api/reports/stock')}>
                  <Package size={16} aria-hidden="true" />
                  <span>Stock</span>
                </button>
                <button type="button" className="secondary" onClick={() => openReport('/api/reports/receivables')}>
                  <ArrowDownLeft size={16} aria-hidden="true" />
                  <span>Créances</span>
                </button>
                <button type="button" className="secondary" onClick={() => openReport('/api/reports/payables')}>
                  <ArrowUpRight size={16} aria-hidden="true" />
                  <span>Dettes</span>
                </button>
                <button type="button" className="secondary" onClick={() => openReport('/api/reports/employees')}>
                  <Users size={16} aria-hidden="true" />
                  <span>Employés &amp; paie</span>
                </button>
                <button
                  type="button"
                  className="secondary bal-reports-all-btn"
                  onClick={() => openReport('/api/reports/combined', { period: reportPeriod, sections: 'balance,stock,receivables,payables,employees' })}
                >
                  <Files size={16} aria-hidden="true" />
                  <span>Tous les rapports</span>
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={async () => {
                    const name = await prompt({
                      title: 'Situation client',
                      message: 'Nom du client (ou partie du nom) pour le rapport PDF.',
                      placeholder: 'Ex. haytam',
                      confirmLabel: 'Ouvrir le rapport',
                    });
                    if (!name?.trim()) return;
                    openReport('/api/reports/client-situation', { name: name.trim() });
                  }}
                >
                  <UserCheck size={16} aria-hidden="true" />
                  <span>Situation client</span>
                </button>
                <button type="button" className="secondary" onClick={() => downloadExport('/api/export/expenses', 'solde-mouvements.csv')}>
                  <FileSpreadsheet size={16} aria-hidden="true" />
                  <span>Excel CSV</span>
                </button>
                <button type="button" className="secondary" onClick={() => downloadExport('/api/export/payments', 'paiements.csv')}>
                  <FileText size={16} aria-hidden="true" />
                  <span>Paiements CSV</span>
                </button>
              </div>

              <p className="bal-reports-hint">Ouvre une page → Imprimer / Enregistrer en PDF</p>
            </div>
          </div>
        </FloatingPortal>
      )}


      <div className="ac-metric-grid">
        <div className="ac-metric">
          <span className="ac-metric-label">Caisse (espèces)</span>
          <strong className="ac-metric-val">{fmt(stats.cashIn - stats.cashOut)} {cur}<MetricTrend k="cash_net" /></strong>
          <span className="ac-metric-meta">+{fmt(stats.cashIn)} / −{fmt(stats.cashOut)}</span>
          <MetricSpark k="cash_net" unit="money" />
        </div>
        <div className="ac-metric">
          <span className="ac-metric-label">Banque &amp; virements</span>
          <strong className="ac-metric-val">{fmt(stats.bankIn - stats.bankOut)} {cur}<MetricTrend k="bank_net" /></strong>
          <span className="ac-metric-meta">+{fmt(stats.bankIn)} / −{fmt(stats.bankOut)}</span>
          <MetricSpark k="bank_net" unit="money" />
        </div>
        <div className="ac-metric">
          <span className="ac-metric-label">Apports propriétaire</span>
          <strong className="ac-metric-val">+{fmt(stats.ownerContrib)} {cur}<MetricTrend k="owner_contrib" /></strong>
          <span className="ac-metric-meta">Capital &amp; compte courant</span>
          <MetricSpark k="owner_contrib" unit="money" />
        </div>
        <div className="ac-metric">
          <span className="ac-metric-label">Prélèvements</span>
          <strong className="ac-metric-val">−{fmt(stats.ownerDraw)} {cur}<MetricTrend k="owner_draw" invert /></strong>
          <span className="ac-metric-meta">Associés &amp; dividendes</span>
          <MetricSpark k="owner_draw" invert unit="money" />
        </div>
      </div>

      <section className="ac-panel bal-tx-card">
        <div className="bal-tx-toolbar">
          <div className="bal-tx-toolbar-left">
            <label className="bal-tx-filter-label">
              <span>Filtrer</span>
              <Select
                value={filterType}
                onChange={(e) => { setFilterType(e.target.value as any); setTxPage(0); }}
              >
                <option value="all">Toutes les écritures</option>
                <option value="income">Recettes</option>
                <option value="expense">Dépenses</option>
                <option value="owner_contrib">Apports</option>
                <option value="owner_draw">Prélèvements</option>
              </Select>
            </label>
            <input
              type="search"
              className="bal-tx-search"
              placeholder="Rechercher…"
              value={txQuery}
              onChange={(e) => { setTxQuery(e.target.value); setTxPage(0); }}
            />
          </div>
          <ListPager
            page={txPage}
            pageSize={50}
            total={sortedRows.length}
            onPageChange={setTxPage}
            className="bal-tx-pager"
          />
        </div>
        <div className="bal-tx-head-title">
          <h2 className="bal-tx-title">Transactions récentes</h2>
          <p className="bal-tx-sub">Derniers mouvements de trésorerie (50 par page)</p>
        </div>
        <div className="bal-tx-list">
          {pagedRows.map((m: any) => {
            const meta = TYPE_META[m.type as EntryType] || TYPE_META.expense;
            const Icon = txIcon((m.type as EntryType) || 'expense', m.category);
            const isIn = m.direction === 'in' || meta.direction === 'in';
            return (
              <div key={m.id} className="bal-tx-row">
                <div className={`bal-tx-icon${isIn ? ' is-in' : ' is-out'}`}>
                  <Icon size={18} strokeWidth={2} />
                </div>
                <div className="bal-tx-main">
                  <div className="bal-tx-name">{m.label || meta.label}</div>
                  <div className="bal-tx-cat">{m.category || meta.label}{m.createdBy ? <span className="bal-tx-actor"> · Créé par {m.createdBy}</span> : null}</div>
                </div>
                <div className="bal-tx-date">{formatTxDate(m.date, intlLocale(lang))}</div>
                <div className={`bal-tx-amount${isIn ? ' is-in' : ' is-out'}`}>
                  {isIn ? '+' : '−'}{fmt(m.amount)} {cur}
                </div>
                <div className="bal-tx-actions">
                  <TimedUndoDelete iconOnly width="34px"
                    deleteLabel="Supprimer"
                    undoLabel="Annuler"
                    initialSeconds={10}
                    onConfirm={() => remove(m.id)}
                  />
                </div>
              </div>
            );
          })}
          {!sortedRows.length && (
            <div className="bal-tx-empty">
              <EmptyState
                title="Aucun mouvement"
                description="Ajoutez une recette, dépense, apport ou prélèvement pour alimenter le solde."
                icon="wallet"
              />
            </div>
          )}
        </div>
      </section>

      {showModal && (
        <FloatingPortal><div className="modal-overlay" onClick={() => { setShowModal(false); setModalError(''); setFieldErrors({}); wz.reset(); }}>
          <div className="modal step-wizard" role="dialog" aria-modal="true" aria-labelledby="balance-wizard-title" onClick={(e) => e.stopPropagation()}>
            <WizardHeader
              eyebrow="TRÉSORERIE"
              title={`Nouvelle écriture — ${TYPE_META[entryType].label}`}
              titleId="balance-wizard-title"
              wz={wz}
              steps={BALANCE_STEPS}
            />
            <div className="step-wizard__body">
            <WizardIntro step={{
              ...BALANCE_STEPS[wz.step - 1],
              hint: wz.step === 1
                ? (TYPE_META[entryType].direction === 'in'
                    ? 'Entrée de trésorerie (affichée en vert, signe +).'
                    : 'Sortie de trésorerie (affichée en rouge, signe −).')
                : BALANCE_STEPS[1].hint,
            }} />
            <StepBody active={wz.step === 1}>
            <div className="grid grid-2">
            <div className="form-row">
              <label>Type</label>
              <Select
                value={entryType}
                onChange={(e) => {
                  const t = e.target.value as EntryType;
                  setEntryType(t);
                  setCategory(catsFor(t)[0]);
                }}
              >
                <option value="expense">Dépense</option>
                <option value="income">Recette</option>
                <option value="owner_contrib">Apport propriétaire</option>
                <option value="owner_draw">Prélèvement propriétaire</option>
              </Select>
            </div>
            <div className="form-row">
              <label>Catégorie</label>
              <Select value={category} onChange={(e) => setCategory(e.target.value)}>
                {catsFor(entryType).map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            </div>
            </div>
            <div className="form-row">
              <label>Libellé *</label>
              <input className={fieldErrors.description ? 'field-error' : undefined} value={description} onChange={(e) => { setDescription(e.target.value); setFieldErrors((x) => ({ ...x, description: '' })); if (modalError) setModalError(''); }} placeholder="Ex. Loyer entrepôt août" /><span className="field-error-msg">{fieldErrors.description || ''}</span>
            </div>
            </StepBody>
            <StepBody active={wz.step === 2}>
            <div className="grid grid-2">
              <div className="form-row">
                <label>Montant *</label>
                <NumberField value={amount} onValueChange={(n) => { setAmount(n); if (modalError) setModalError(''); }} step="0.01" min={0.01} />
              </div>
              <div className="form-row">
                <label>Date</label>
                <DatePicker value={expenseDate} onChange={setExpenseDate} />
              </div>
            </div>
            <div className="grid grid-2">
              <div className="form-row">
                <label>Mode de paiement</label>
                <Select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                  <option value="cash">Espèces (caisse)</option>
                  <option value="bank">Banque / virement</option>
                  <option value="card">Carte</option>
                  <option value="check">Chèque</option>
                </Select>
              </div>
              <div className="form-row">
                <label>Tiers / note</label>
                <input value={vendorName} onChange={(e) => setVendorName(e.target.value)} />
              </div>
            </div>
            <div className="form-row">
              <label>Notes</label>
              <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
            </StepBody>
            <ModalFormError message={modalError} />
            </div>
            <WizardFoot
              wz={wz}
              title="Nouvelle écriture"
              stepLabel={BALANCE_STEPS[wz.step - 1].label}
              onCancel={() => { setShowModal(false); setModalError(''); setFieldErrors({}); wz.reset(); }}
              onBack={() => setModalError('')}
              onNext={() => {
                if (wz.step === 1 && !description.trim()) {
                  setFieldErrors((x) => ({ ...x, description: 'La description est obligatoire.' }));
                  setModalError('Indiquez un libellé pour continuer.');
                  return false;
                }
                setModalError('');
                return true;
              }}
              onSubmit={create}
              submitLabel="Enregistrer"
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
          confirmLabel="Confirmer la suppression"
          onCancel={() => { setPwOpen(false); setPendingAction(null); }}
          onConfirm={async (password) => { await pendingAction(password); }}
        />
      )}
    </div>
  );
}
