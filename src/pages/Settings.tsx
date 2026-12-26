import { Activity as FollowActivity, Download as FollowDownload, Lock as FollowLock, Play as FollowPlay, QrCode as FollowQrCode, Unlock as FollowUnlock } from 'lucide-react';
import { CalendarDays as TriageCalendarDays, Download as TriageDownload, Eye as TriageEye, Plus as TriagePlus, RefreshCw as TriageRefreshCw, Save as TriageSave } from 'lucide-react';
import { FileSpreadsheet as SweepFileSpreadsheet, Save as SweepSave, X as SweepX } from 'lucide-react';
import { restoreElapsedSeconds } from '../lib/restoreProgress';
import '../styles/settings-experience.css';
import { reportBackupDiagnostic } from '../lib/backupDiagnostics';
import { describeRestoreFailure } from '../lib/restoreFeedback';
import BackupRestoreScope, { isSupportedAbk, restoreScopeExplanation, restoreScopeOption } from '../components/settings/BackupRestoreScope';
import { DefaultAvatar } from '../components/ui/DefaultAvatar';
import CatalogNames, { emptyCatalogNames } from '../components/settings/CatalogNames';
import { langMeta, t as translateText, translate, useLang } from '../i18n/core';
import { DEFAULT_CATEGORIES, DEFAULT_UNITS } from '../../worker/lib/product-defaults';
import QrLoginPanel from '../components/settings/QrLoginPanel';
import { LanguageSoonDialog } from '../components/LanguageSoonDialog';
import SettingsUserDialog from '../components/SettingsUserDialog';
import { isFeatureEnabled } from '../lib/featureFlags';
import { EditProfile, type ProfileData } from '../components/ui/EditProfile';
import { profileDataFromServer } from '../lib/profilePrefs';
import ImageLightbox from '../components/ui/ImageLightbox';
import { ListPager } from '../components/ui/ListPager';
import { TimedUndoDelete, SaveToggle } from '../components/ui';
import { RowActionsMenu } from '../components/ui/RowActionsMenu';
import TopPageActions from '../components/TopPageActions';
import { bounce, setPageGuard } from '../lib/unsavedGuard';
import { Suspense, useEffect, useState, useCallback, useRef } from 'react';
import { MonthPicker } from '../components/DatePicker';
import {
  Activity,
  BarChart3,
  Download,
  Languages,
  Layers,
  ListFilter,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { APP_VERSION } from '../version';
import { createPortal } from 'react-dom';
import { api, BASE, peekCachedSettings, type BackupRunHistoryRow } from '../api';
import type { BackupFailureDetail, BackupFailureReason } from '../../shared/backupDiagnostics';
import { isBackupSnapshotKey } from '../../shared/backupKeys';
import { START_PAGES, getStartPage, setStartPage } from '../lib/startPage';
import { removePasskeyLocally, registerWebAuthn, getCachedFingerprint, getDeviceLabel, getDeviceMeta, setStoredBiometricCredentialId, isWebAuthnAvailable } from '../fingerprint';
import { isDemoToken } from '../lib/demoSession';
import { settingsEqual } from '../lib/settingsEqual';
import { getToken, canAccessAdminSettings, canAccessCompanySettings, getRole, setProfileCache } from '../auth';
import SaveFeedback from '../components/SaveFeedback';
import PasswordConfirm from '../components/PasswordConfirm';
import NumberField from '../components/NumberField';
import { useUi } from '../components/AppDialogs';
import { friendlyError, validateWrPrefix } from '../lib/errors';
import { validateSettingsCompany, firstError } from '../lib/formValidate';
import { getDensity, getUiScale, setDensity, subscribeUiPrefs, type Density, type UiScale } from '../lib/density';
import { lazyRetry } from '../lib/lazyRetry';
import { restartOnboarding } from '../lib/onboarding';
import { startAtlasLoading, setAtlasLoading, doneAtlasLoading } from '../components/AtlasLoadingBar';
import { VALUATION_METHOD_OPTIONS } from '../lib/labels';
import IntegrationsPanel from '../components/IntegrationsPanel';
import ProviderHealthPanel from '../components/settings/ProviderHealthPanel';
import PageSkeleton, { DesktopTableSkeleton } from '../components/PageSkeleton';
import GithubReportsPanel from '../components/settings/GithubReportsPanel';
import AuditIpCell from '../components/audit/AuditIpCell';
import { AuditRequestDetails } from '../components/audit/AuditRequestDetails';
import { AuditAgentExplanation } from '../components/audit/AuditAgentExplanation';
import BackupStatusStrip from '../components/settings/BackupStatusStrip';
import BackupDiagnosticsPanel from '../components/settings/BackupDiagnosticsPanel';
import { AlertsPanel } from '../components/atlas-v209-panels';
import AgentPermissionsPanel from '../components/AgentPermissionsPanel';
import AppUpdatePanel from '../components/settings/AppUpdatePanel';
import DesktopWebCoreUpdateSection from '../components/settings/DesktopWebCoreUpdateSection';
import { isDesktopUpdatesAvailable } from '../lib/webCoreUpdates';
import DesktopAppSettings from '../components/settings/DesktopAppSettings';
import { getDesktopSettingsBridge } from '../lib/desktopHost';
import { useStrictOfflineMode } from '../lib/useOfflineMode';
import AgentSecurityPanel from '../components/AgentSecurityPanel';
import AccountSecurityPanel from '../components/AccountSecurityPanel';
import { resetWelcome } from '../lib/welcome';
import { DeltaChip } from '../components/DeltaChip';
import Select from '../components/ui/Select';
// Load specialized panels only when the user visits their section. Each
// boundary resolves independently so a slow panel cannot hide other settings.
const AgentModelSettings = lazyRetry(() => import('../components/settings/AgentModelSettings'));
const DatabaseHealth = lazyRetry(() => import('../components/settings/DatabaseHealth'));
const AgentDataExport = lazyRetry(() => import('../components/settings/AgentDataExport'));
const ApiLogPanel = lazyRetry(() => import('../components/audit/ApiLogPanel'));
const AgentKnowledgePanel = lazyRetry(() => import('../components/settings/AgentKnowledgePanel'));
function SettingsPanelFallback({ title, description }: { title: string; description: string }) {
  return (
    <section className="card" aria-busy="true" aria-label={title} role="status" style={{ marginBottom: 16, padding: 18 }}>
      <h2 style={{ margin: '0 0 6px', fontSize: 19 }}>{title}</h2>
      <p className="muted" style={{ margin: '0 0 14px', fontSize: 12 }}>{description}</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 10 }}>
        {[0, 1, 2].map(index => <div key={index} className="card" style={{ minHeight: 66, padding: 12 }}>
          <div className="skeleton" style={{ width: '48%', height: 12, marginBottom: 12 }} />
          <div className="skeleton" style={{ width: '88%', height: 10, marginBottom: 8 }} />
          <div className="skeleton" style={{ width: '62%', height: 10 }} />
        </div>)}
      </div>
    </section>
  );
}
const panelLoading = <p role="status">Chargement de la section…</p>;

export default function Settings() {
  const navigate = useNavigate();
  const location = useLocation();
  const strictOffline = useStrictOfflineMode();
  // v0.7.6 — préférence « page d'ouverture » (localStorage, par appareil)
  const [startPagePref, setStartPagePref] = useState<string>(() => getStartPage());
  const [startPageSaved, setStartPageSaved] = useState(false);

  const [uiDensity, setUiDensity] = useState<Density>(() => getDensity());
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [qrSectionOpen, setQrSectionOpen] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; name: string } | null>(null);
  // Filled from GET /api/auth/me (database); no local-only copy any more.
  const [profileData, setProfileData] = useState<ProfileData>(() => profileDataFromServer({}, null));
  const [, setUiScaleState] = useState<UiScale>(() => getUiScale());
  const { confirm, prompt, toast } = useUi();
  const [initialSettings] = useState(() => peekCachedSettings()?.data || null);
  const [settings, setSettings] = useState<any>(initialSettings);
  const [passkeys, setPasskeys] = useState<any[]>([]);
  const [passkeysLoading, setPasskeysLoading] = useState(false);
  const [passkeyAdding, setPasskeyAdding] = useState(false);
  const [passkeyMsg, setPasskeyMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [profileForm, setProfileForm] = useState({
    display_name: '', email: '', phone: '', avatar_url: '', notes: '', username: '', role: '',
  });
  const [profileSaving, setProfileSaving] = useState(false);

  const [loading, setLoading] = useState(!initialSettings);
  const [companySummaryStatus, setCompanySummaryStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>(initialSettings ? 'ready' : 'idle');
  const [settingsLoadError, setSettingsLoadError] = useState(false);
  const [settingsRetry, setSettingsRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveOk, setSaveOk] = useState(false);
  // Last loaded / saved settings: « Annuler » restores it in place (no reload).
  const savedSettingsRef = useRef<any>(initialSettings);
  const settingsDirty = !settingsEqual(settings, savedSettingsRef.current);
  const [langOpen, setLangOpen] = useState(false);
  const uiLang = useLang();
  const [justSaved, setJustSaved] = useState(false);

  const [saveMsg, setSaveMsg] = useState('');
  const [saveMsgType, setSaveMsgType] = useState<'success' | 'error'>('success');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [, setSettingsFormError] = useState('');
  const [monthPackError, setMonthPackError] = useState('');
  const [monthPack, setMonthPack] = useState(() => new Date().toISOString().slice(0, 7));
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    const flashEl = (el: Element) => {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const h = el as HTMLElement;
      h.classList.add('settings-anchor-flash');
      // focus first input inside
      const input = h.querySelector('input, select, textarea, button') as HTMLElement | null;
      if (input && typeof input.focus === 'function') {
        try { input.focus({ preventScroll: true }); } catch { try { input.focus(); } catch { /* */ } }
      }
      window.setTimeout(() => h.classList.remove('settings-anchor-flash'), 2200);
    };

    const tryScroll = (id?: string, tab?: string): boolean => {
      if (!id && !tab) return false;
      const el =
        (id && document.querySelector('[data-settings-anchor="' + id + '"]')) ||
        (tab && document.querySelector('[data-settings-anchor="sec-' + tab + '"]')) ||
        null;
      if (el) {
        flashEl(el);
        try { sessionStorage.removeItem('atlas-settings-pending-anchor'); } catch { /* */ }
        return true;
      }
      return false;
    };

    const scrollWithRetry = (id?: string, tab?: string) => {
      let tries = 0;
      const tick = () => {
        if (tryScroll(id, tab)) return;
        tries += 1;
        if (tries < 40) window.setTimeout(tick, 50);
      };
      // wait a frame so React paints the tab
      requestAnimationFrame(() => requestAnimationFrame(tick));
    };

    const onGo = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      const id = d.id as string | undefined;
      const tab = d.tab as string | undefined;
      try {
        sessionStorage.setItem(
          'atlas-settings-pending-anchor',
          JSON.stringify({ id: id || '', tab: tab || '' }),
        );
      } catch { /* */ }
      if (tab) setSearchParams({ tab }, { replace: true, state: location.state });
      scrollWithRetry(id, tab);
    };
    window.addEventListener('atlas-settings-go-anchor', onGo as EventListener);
    return () => window.removeEventListener('atlas-settings-go-anchor', onGo as EventListener);
  }, [setSearchParams, location.state]);



  // v0.7.7 — 'agent' était absent : ?tab=agent retombait sur profile (« tap = page profil »)
  // v0.9.3 — payroll / fec / dunning avaient un panneau mais retombaient sur profile.
  const VALID_TABS = new Set(['profile', 'agent', 'company', 'attendance', 'payroll', 'fec', 'legal', 'invoicing', 'dunning', 'documents', 'warehouse', 'categories', 'integrations', 'provider-health', 'app', 'desktop', 'admin', 'audit', 'database']);
  const desktopBridgeAvailable = getDesktopSettingsBridge() !== null;
  // The desktop tab hosts both the settings-bridge controls and the IPC v2
  // web-core update section, so it is available when either bridge exists.
  const desktopTabAvailable = desktopBridgeAvailable || isDesktopUpdatesAvailable();
  const tabFromUrl = searchParams.get('tab') || 'profile';
  const offlineAllowedTabs = new Set(['profile', 'desktop']);
  const activeTab = VALID_TABS.has(tabFromUrl)
    && (tabFromUrl !== 'desktop' || desktopTabAvailable)
    && (!strictOffline || offlineAllowedTabs.has(tabFromUrl))
    ? tabFromUrl
    : 'profile';
  // Provider diagnostics remain owner-only even though legacy admins can access
  // the broader Database and API & Keys settings.
  const canViewProviderHealth = getRole() === 'owner';
  const needsCompanySettings = ['company', 'attendance', 'legal', 'invoicing', 'documents', 'warehouse'].includes(activeTab);

  // When tab content is ready, honor pending anchor (Windows-style: open page + focus control)
  useEffect(() => {
    if (loading && needsCompanySettings) return;
    let raw: string | null = null;
    try { raw = sessionStorage.getItem('atlas-settings-pending-anchor'); } catch { /* */ }
    if (!raw) return;
    let p: { id?: string; tab?: string } = {};
    try { p = JSON.parse(raw); } catch { return; }
    if (p.tab && p.tab !== activeTab) return;

    let cancelled = false;
    let tries = 0;
    const run = () => {
      if (cancelled) return;
      const el = p.id
        ? document.querySelector('[data-settings-anchor="' + p.id + '"]')
        : null;
      if (el) {
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
        (el as HTMLElement).classList.add('settings-anchor-flash');
        const focusable = el.querySelector('input:not([type=hidden]), select, textarea, button, [tabindex]') as HTMLElement | null;
        if (focusable) {
          try { focusable.focus({ preventScroll: true }); } catch { try { focusable.focus(); } catch { /* */ } }
        }
        window.setTimeout(() => (el as HTMLElement).classList.remove('settings-anchor-flash'), 2400);
        try { sessionStorage.removeItem('atlas-settings-pending-anchor'); } catch { /* */ }
        return;
      }
      tries += 1;
      if (tries < 50) window.setTimeout(run, 40);
    };
    // Double rAF + small delay so conditional tab JSX is mounted
    const t = window.setTimeout(() => {
      requestAnimationFrame(() => requestAnimationFrame(run));
    }, 30);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [activeTab, loading, needsCompanySettings]);


  // mailbox removed — fall through via VALID_TABS
  const setActiveTab = (id: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', id);
    setSearchParams(next, { replace: true, state: location.state });
  };
  const [backupList, setBackupList] = useState<{ key: string; size?: number; uploaded?: string | null }[]>([]);
  const [selectedBackupKey, setSelectedBackupKey] = useState('');
  const [backupCheckedAt, setBackupCheckedAt] = useState<string | null>(null);
  const [backupCronJob, setBackupCronJob] = useState<{ id: string; status: string; queued_at: string | null; started_at: string | null; finished_at: string | null; attempts: number; skipped: boolean | null; snapshot_written: boolean | null; bytes: number | null; changed_tables: number | null; failure_code: string | null; failure_stage: string | null; failure_reason: BackupFailureReason | null; failure_detail: BackupFailureDetail | null; skip_reason: 'cooldown' | 'unchanged' | null } | null>(null);
  const [backupStatusStatus, setBackupStatusStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [backupHistory, setBackupHistory] = useState<BackupRunHistoryRow[]>([]);
  const [backupHistoryStatus, setBackupHistoryStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [backupHistoryTruncated, setBackupHistoryTruncated] = useState(false);
  const [backupListStatus, setBackupListStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [backupListTruncated, setBackupListTruncated] = useState(false);
  const [backupListTotal, setBackupListTotal] = useState(0);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreBusinessOnly, setRestoreBusinessOnly] = useState(true);
  const [restoreJob, setRestoreJob] = useState<any>(null);
  const [restoreMsg, setRestoreMsg] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  useEffect(() => {
    if (!(restoreBusy || backupBusy)) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
      document.documentElement.style.overflow = '';
    };
  }, [restoreBusy, backupBusy]);
  const backupListGeneration = useRef(0);
  const backupStatusGeneration = useRef(0);
  const backupHistoryGeneration = useRef(0);
  const reportedBackupCronFailure = useRef<string | null>(null);
  const [opStartedAt, setOpStartedAt] = useState<number>(0);
  const [restoreClock, setRestoreClock] = useState(() => Date.now());
  useEffect(() => {
    if (!restoreBusy) return;
    setOpStartedAt(current => current || Date.now());
    setRestoreClock(Date.now());
    const timer = window.setInterval(() => setRestoreClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [restoreBusy]);
  // secretaire never stays on admin tab
  const [isOwner, setIsOwner] = useState(false);
  const [adminUsers, setAdminUsers] = useState<any[]>([]);
  const [ownerInfo, setOwnerInfo] = useState<any>(null);
  const [adminConfig, setAdminConfig] = useState<any>(null);
  const [newUser, setNewUser] = useState({ username: '', password: '', display_name: '', role: 'secretaire', email: '' });
  const [userCreateOpen, setUserCreateOpen] = useState(false);
  const [newUserError, setNewUserError] = useState('');
  const closeUserCreate = () => { setUserCreateOpen(false); setNewUserError(''); setNewUser({ username: '', password: '', display_name: '', role: 'secretaire', email: '' }); };
  const [pwOpen, setPwOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<null | ((password: string) => Promise<void>)>(null);
  const [pwTitle, setPwTitle] = useState('');
  const [categories, setCategories] = useState<any[]>([]);
  const [units, setUnits] = useState<any[]>([]);
  const [unitNames, setUnitNames] = useState(emptyCatalogNames);
  const [editingCat, setEditingCat] = useState<any>(null);
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false);
  const [unitDialogOpen, setUnitDialogOpen] = useState(false);
  const closeCategoryDialog = () => { setCategoryDialogOpen(false); setEditingCat(null); setCatNames(emptyCatalogNames()); setCatDesc(''); setCatalogDialogError(''); };
  const closeUnitDialog = () => { setUnitDialogOpen(false); setEditingUnit(null); setUnitNames(emptyCatalogNames()); setCatalogDialogError(''); };
  const [editingUnit, setEditingUnit] = useState<any>(null);
  const [editingUser, setEditingUser] = useState<any>(null);
  const [catNames, setCatNames] = useState(emptyCatalogNames);
  const [catDesc, setCatDesc] = useState('');
  const [catSaving, setCatSaving] = useState(false);
  const [catalogDialogError, setCatalogDialogError] = useState('');
  const [auditLog, setAuditLog] = useState<any[]>([]);
  const [auditDetailRow, setAuditDetailRow] = useState<any | null>(null);
  const [journalView, setJournalView] = useState<'all' | 'audit' | 'api'>('all');
  const [journalReset, setJournalReset] = useState(0);
  useEffect(() => {
    if (!auditDetailRow) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setAuditDetailRow(null); };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [auditDetailRow]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [, setAuditCursor] = useState<string | null>(null);
  const [auditCursorStack, setAuditCursorStack] = useState<(string | null)[]>([null]);
  const [auditMeta, setAuditMeta] = useState<{ limit: number; has_more: boolean; next_cursor: string | null; cursor: string | null } | null>(null);
  const [auditQ, setAuditQ] = useState('');
  const [auditRange, setAuditRange] = useState<'24h' | '7d' | '30d'>('7d');
  const [auditAction, setAuditAction] = useState('');
  const [auditStats, setAuditStats] = useState<any>(null);
  const [payrollRates, setPayrollRates] = useState<any>(null);
  const [payrollSaving, setPayrollSaving] = useState(false);
  const [fecAccounts, setFecAccounts] = useState<any[] | null>(null);
  const [fecSaving, setFecSaving] = useState(false);
  const [dunningCfg, setDunningCfg] = useState<any>(null);
  const [dunningSaving, setDunningSaving] = useState(false);
  const AUDIT_PAGE = 80;

  const roleLabel = (r: string) => {
    if (r === 'owner') return translate('Propriétaire', uiLang);
    if (r === 'admin') return translate('Admin', uiLang);
    if (r === 'secretaire') return translate('Secrétaire', uiLang);
    if (r === 'stock') return translate('Magasinier (scan & stock)', uiLang);
    return translate('Utilisateur', uiLang);
  };

  const flash = (msg: string, type: 'success' | 'error' = 'success') => {
    setSaveMsg(msg);
    setSaveMsgType(type);
    // Single channel — section handlers may also set localSectionError
    if (type === 'error') setSettingsFormError(msg);
    else setSettingsFormError('');
    setTimeout(() => {
      setSaveMsg((m) => (m === msg ? '' : m));
    }, 4500);
  };


  const canViewJournal = canAccessAdminSettings() || isOwner;
  const [journalMode, setJournalMode] = useState<'pending' | 'r2' | 'legacy' | 'supabase' | 'error'>('pending');
  const [journalModeRetry, setJournalModeRetry] = useState(0);
  type JournalQueueStatus = Awaited<ReturnType<typeof api.getJournalBufferStatus>>['data'];
  const [journalQueue, setJournalQueue] = useState<JournalQueueStatus | null>(null);
  const [journalQueueError, setJournalQueueError] = useState(false);
  useEffect(() => {
    if (activeTab !== 'audit' || journalMode !== 'supabase') return;
    let alive = true;
    let pending = false;
    let lastAttempt = 0;
    const refresh = () => {
      if (!alive || document.visibilityState !== 'visible' || pending || Date.now() - lastAttempt < 120_000) return;
      pending = true;
      lastAttempt = Date.now();
      void api.getJournalBufferStatus().then(r => { if (alive) { setJournalQueue(r.data); setJournalQueueError(false); } }).catch(() => { if (alive) setJournalQueueError(true); }).finally(() => { pending = false; });
    };
    refresh();
    const timer = window.setInterval(refresh, 120_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { alive = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [activeTab, journalMode]);
  useEffect(() => {
    if (activeTab !== 'audit' || !canViewJournal) return;
    let alive = true;
    let started = false;
    setJournalMode('pending');
    const startWhenVisible = () => {
      if (!alive || started || document.visibilityState !== 'visible') return;
      started = true;
      api.getJournalMode().then((result) => {
        if (alive) setJournalMode(result.data?.mode === 'r2' ? 'r2' : result.data?.mode === 'legacy' ? 'legacy' : result.data?.mode === 'supabase' ? 'supabase' : 'error');
      }).catch(() => { if (alive) setJournalMode('error'); });
    };
    startWhenVisible();
    document.addEventListener('visibilitychange', startWhenVisible);
    return () => { alive = false; document.removeEventListener('visibilitychange', startWhenVisible); };
  }, [activeTab, canViewJournal, journalModeRetry]);

  const auditQueryLoaded = useRef('');
  const auditLastAttempt = useRef(0);
  const auditGeneration = useRef(0);
  const auditPending = useRef(0);
  useEffect(() => {
    if ((journalMode === 'legacy' || journalMode === 'supabase') && activeTab === 'audit' && (canAccessAdminSettings() || isOwner) && (auditQueryLoaded.current !== `${auditRange}:${auditAction}` || (auditCursorStack.length === 1 && Date.now() - auditLastAttempt.current >= (journalMode === 'supabase' ? 120_000 : 300_000)))) {
      auditQueryLoaded.current = `${auditRange}:${auditAction}`;
      void loadAuditPage(null, auditQ, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, auditRange, auditAction, journalMode]);

  // Avoid a permanently stale first page while a user leaves Settings open.
  // Do not move paginated users back to page one, or poll a hidden tab.
  useEffect(() => {
    if ((journalMode !== 'legacy' && journalMode !== 'supabase') || activeTab !== 'audit' || !(canAccessAdminSettings() || isOwner)) return;
    const refreshIfStale = () => {
      if (document.visibilityState === 'visible' && !auditPending.current && auditCursorStack.length === 1 && Date.now() - auditLastAttempt.current >= (journalMode === 'supabase' ? 120_000 : 300_000)) {
        void loadAuditPage(null, auditQ, true);
      }
    };
    const timer = window.setInterval(refreshIfStale, 60_000);
    document.addEventListener('visibilitychange', refreshIfStale);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refreshIfStale); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, auditRange, auditAction, auditQ, auditCursorStack, isOwner, journalMode]);

  // Force profile when the current role cannot access this Settings destination.
  useEffect(() => {
    if ((!canAccessCompanySettings() && activeTab !== 'profile' && activeTab !== 'agent') ||
        (activeTab === 'provider-health' && !canViewProviderHealth)) {
      setActiveTab('profile');
    }
  }, [activeTab, isOwner, canViewProviderHealth]);


  const refreshBackupStatus = useCallback(async (isCurrent: () => boolean = () => true) => {
    const generation = ++backupStatusGeneration.current;
    setBackupStatusStatus('loading');
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const check = await api.backupStatus(controller.signal);
      if (!isCurrent() || generation !== backupStatusGeneration.current) return;
      setBackupCheckedAt(check.data?.last_checked || null);
      if (check.data?.cron_status === 'unavailable') {
        setBackupStatusStatus('error');
        return;
      }
      const cronJob = check.data?.cron_job || null;
      setBackupCronJob(cronJob);
      setBackupStatusStatus('ready');
      if (cronJob?.status === 'failed') {
        const failureKey = cronJob.finished_at || 'failed';
        if (reportedBackupCronFailure.current !== failureKey) {
          reportedBackupCronFailure.current = failureKey;
          reportBackupDiagnostic('cron');
        }
      } else {
        reportedBackupCronFailure.current = null;
      }
    } catch {
      if (isCurrent() && generation === backupStatusGeneration.current) setBackupStatusStatus('error');
    } finally { window.clearTimeout(timeout); }
  }, []);

  // A 202 means only that Rivet accepted the backup job. Keep the Settings
  // status fresh while a queued/running job is still in flight.
  const backupCronStatus = backupCronJob?.status;
  useEffect(() => {
    if (activeTab !== 'database' || !backupCronStatus || !['queued', 'running'].includes(backupCronStatus)) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshBackupStatus();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [activeTab, backupCronStatus, refreshBackupStatus]);

  const refreshBackupHistory = useCallback(async () => {
    const generation = ++backupHistoryGeneration.current;
    setBackupHistoryStatus('loading');
    try {
      const result = await api.backupHistory();
      if (generation !== backupHistoryGeneration.current) return;
      if (!Array.isArray(result.data)) throw new Error('Historique indisponible');
      setBackupHistory(result.data);
      setBackupHistoryTruncated(result.truncated === true);
      setBackupHistoryStatus('ready');
    } catch {
      if (generation !== backupHistoryGeneration.current) return;
      setBackupHistoryStatus('error');
    }
  }, []);

  const loadBackupList = useCallback(async (quiet = false) => {
    const generation = ++backupListGeneration.current;
    setBackupListStatus('loading');
    setBackupCheckedAt(null);
    void refreshBackupStatus(() => generation === backupListGeneration.current);
    void refreshBackupHistory();
    try {
      const r = await api.backupList();
      if (!Array.isArray(r.data) || r.complete !== true) throw new Error('Liste indisponible ou incomplète');
      const raw = r.data;
      if (generation !== backupListGeneration.current) return raw;
      // Current snapshots and legacy 30m archives are restore-compatible;
      // pre-revert safety copies remain hidden from the restore dropdown.
      const items = raw.filter((x) => x.key === 'backups/latest.abk' || isBackupSnapshotKey(x.key));
      setBackupListTruncated(r.truncated === true);
      setBackupListTotal(Number.isSafeInteger(r.total) && r.total >= 0 ? r.total : items.length);
      setBackupList(items);
      setSelectedBackupKey(current => items.some(item => item.key === current) ? current : (items.find(item => item.key === 'backups/latest.abk')?.key || items[0]?.key || ''));
      setBackupListStatus('ready');
      return items;
    } catch (e: any) {
      if (generation !== backupListGeneration.current) return [];
      setBackupListStatus('error');
      setBackupCheckedAt(null);
      if (!quiet) toast(e?.message || 'Liste indisponible', 'error');
      return [];
    }
  }, [refreshBackupHistory, refreshBackupStatus, toast]);

  const previousBackupCronStatus = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousBackupCronStatus.current;
    previousBackupCronStatus.current = backupCronStatus || null;
    if (activeTab === 'database' && (previous === 'queued' || previous === 'running') && (backupCronStatus === 'ok' || backupCronStatus === 'failed')) {
      void loadBackupList(true);
    }
  }, [activeTab, backupCronStatus, loadBackupList]);

  useEffect(() => {
    if (activeTab !== 'database' || !(canAccessAdminSettings() || isOwner)) return;
    // Refresh the cron, history, and R2 evidence on entry; do not poll while
    // the backup tab is idle. cron-job.org owns the actual schedule.
    void loadBackupList(true);
  }, [activeTab, isOwner, loadBackupList]);

  // Persistent restore progress (survives refresh)
  useEffect(() => {
    let alive = true;
    let timer: any;
    const tick = async () => {
      try {
        const jid = localStorage.getItem('atlas_restore_job_id') || '';
        if (!jid && !restoreBusy) return;
        const r = await api.backupRestoreStatus(jid || undefined);
        const job = r?.data;
        if (!alive) return;
        if (job) {
          if (job.status === 'running' || job.status === 'pending') reportBackupDiagnostic('restore', job.error);
          setRestoreJob(job);
          setRestoreBusy(job.status === 'running' || job.status === 'pending');
          if (job.status === 'ok' || job.status === 'failed') {
            localStorage.removeItem('atlas_restore_job_id');
                        doneAtlasLoading();
            setRestoreMsg(job.status === 'failed' ? describeRestoreFailure(job) : (job.message || 'Restauration terminée'));
            if (job.status === 'ok') toast(job.message || 'Restauration OK', 'success');
            else { reportBackupDiagnostic('restore', job.error); toast(describeRestoreFailure(job), 'error'); }
          } else {
            timer = setTimeout(tick, 2500);
          }
        }
      } catch {
        // Back off harder on network / 429 so we don't hammer the rate limit
        if (alive && localStorage.getItem('atlas_restore_job_id')) timer = setTimeout(tick, 5000);
      }
    };
    if (localStorage.getItem('atlas_restore_job_id')) {
      setRestoreBusy(true);
      void tick();
    }
    return () => { alive = false; clearTimeout(timer); };
  }, []);


  useEffect(() => {
    const refreshSummary = activeTab === 'profile' || activeTab === 'admin';
    const shouldLoad = refreshSummary || needsCompanySettings || settingsRetry > 0;
    if (!shouldLoad) { setLoading(false); return; }
    if (settingsDirty) {
      setCompanySummaryStatus((status) => status === 'loading'
        ? savedSettingsRef.current ? 'ready' : 'idle'
        : status);
      return;
    }
    let alive = true;
    if (needsCompanySettings && !savedSettingsRef.current) setLoading(true);
    setCompanySummaryStatus('loading');
    setSettingsLoadError(false);
    api.getSettings(true)
      .then((r) => {
        if (!alive) return;
        const next = r.data;
        if (!next || typeof next !== 'object') throw new Error('Invalid settings');
        savedSettingsRef.current = next;
        setSettings(next);
        setCompanySummaryStatus('ready');
      })
      .catch(() => {
        if (!alive) return;
        setCompanySummaryStatus('error');
        if (!savedSettingsRef.current) setSettingsLoadError(true);
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [activeTab, settingsRetry, needsCompanySettings, settingsDirty]);

  useEffect(() => {
    api.getMe().then((r) => {
      const m = r.data || {};
      const owner = !!(m.is_owner || m.role === 'owner' || m.role === 'admin');
      setIsOwner(owner);
      setProfileForm({
        display_name: m.display_name || '',
        email: m.email || '',
        phone: m.phone || '',
        avatar_url: m.avatar_url || '',
        notes: m.notes || '',
        username: m.username || '',
        role: m.role || '',
      });
      setProfileCache({
        display_name: m.display_name || '',
        avatar_url: m.avatar_url || '',
        username: m.username,
        role: m.role,
      });
      setProfileData((prev) => profileDataFromServer(m, prev));
    }).catch(() => setIsOwner(false));
  }, []);

  const catalogLoaded = useRef(false);
  const [catalogStatus, setCatalogStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [catalogRetry, setCatalogRetry] = useState(0);
  useEffect(() => {
    if (activeTab !== 'categories' || !canAccessCompanySettings() || catalogLoaded.current) return;
    catalogLoaded.current = true;
    setCatalogStatus('loading');
    Promise.all([api.getCategories(), api.getUnits()]).then(([cats, unitsResult]) => {
      setCategories(cats.data || []); setUnits(unitsResult.data || []); setCatalogStatus('ready');
    }).catch(() => { catalogLoaded.current = false; setCatalogStatus('error'); });
  }, [activeTab, catalogRetry]);

  const adminLoaded = useRef(false);
  useEffect(() => {
    if (activeTab !== 'admin' || !(canAccessAdminSettings() || isOwner) || adminLoaded.current) return;
    adminLoaded.current = true;
    Promise.all([api.getAdminUsers(), api.getAdminConfig()]).then(([users, config]) => {
      setOwnerInfo(users.data?.owner); setAdminUsers(users.data?.users || []); setAdminConfig(config.data);
    }).catch(() => { adminLoaded.current = false; toast('Impossible de charger les données administrateur.', 'error'); });
  }, [activeTab, isOwner]);

  /** Cursor-based audit pages. reset=true clears history (search / first page). */
  const loadAuditPage = async (cursor: string | null = null, q = auditQ, reset = false) => {
    if (journalMode !== 'legacy' && journalMode !== 'supabase') return;
    const generation = ++auditGeneration.current;
    auditPending.current++;
    auditLastAttempt.current = Date.now();
    setAuditLoading(true);
    setAuditError('');
    try {
      const a = await api.getAuditLog({
        limit: AUDIT_PAGE,
        cursor: cursor || undefined,
        q: q || undefined,
        action: auditAction || undefined,
        range: auditRange,
        stats: reset || cursor == null,
      });
      if (generation !== auditGeneration.current) return;
      setAuditLog(a.data || []);
      setAuditMeta(a.meta || null);
      if (a.meta?.stats) setAuditStats(a.meta.stats);
      else if (reset || cursor == null) setAuditStats(null);
      if (reset) setAuditCursorStack([null]);
      else if (cursor) setAuditCursor(cursor);
    } catch (error: any) {
      if (generation !== auditGeneration.current) return;
      auditQueryLoaded.current = '';
      setAuditLog([]);
      setAuditMeta(null);
      setAuditStats(null);
      setAuditError(error?.code === 'JOURNAL_SUPABASE_UNAVAILABLE' ? error.message : 'Impossible de charger le journal. Réessayez plus tard.');
    } finally {
      auditPending.current--;
      if (generation === auditGeneration.current) setAuditLoading(false);
    }
  };


  useEffect(() => {
    if (!justSaved) return undefined;
    const t = window.setTimeout(() => setJustSaved(false), 2200);
    return () => window.clearTimeout(t);
  }, [justSaved]);

  useEffect(() => {
    if (settingsDirty) setJustSaved(false);
  }, [settingsDirty]);

  const update = (field: string, value: any) => {
    setSettings((prev: any) => ({ ...prev, [field]: value }));
    if (field === 'company_name') setCompanySummaryStatus('ready');
  };
  /** Settings dirtiness is derived from the edited values and saved snapshot. */
  const editSettings = (fn: (prev: any) => any) => {
    setSettings(fn);
  };


  /** Shake the floating save actions when navigation is blocked or validation fails. */
  const bounceSaveActions = useCallback(() => {
    window.requestAnimationFrame(() => bounce(document.querySelector('.ac-settings-float')));
  }, []);

  /** « Annuler » : revert every unsaved field to the last loaded/saved values in place. */
  const discardSettings = () => {
    if (savedSettingsRef.current) setSettings(savedSettingsRef.current);
    setFieldErrors({});
    setSaveOk(false);
  };

  const save = async () => {
    const merged = { ...s, ...settings };
    if (merged.credit_prefix != null) {
      const p = validateWrPrefix(merged.credit_prefix);
      if (!p.ok) {
        flash(p.error, 'error'); /* pas de toast — bannière dans la page */
        bounceSaveActions();
        setActiveTab('invoicing');
        return;
      }
      merged.credit_prefix = p.value;
    }
    if (merged.next_credit_number != null) {
      const n = Number(merged.next_credit_number);
      if (!Number.isFinite(n) || n < 1 || Math.floor(n) !== n) {
        const msg = 'Le prochain numéro WR doit être un entier ≥ 1.';
        flash(msg, 'error');
        bounceSaveActions();
        setActiveTab('invoicing');
        return;
      }
    }
    const errs = validateSettingsCompany(merged);
    if (Object.keys(errs).length) {
      setFieldErrors(errs);
      const msg = firstError(errs) || 'Complétez les champs obligatoires.';
      flash(msg, 'error');
      bounceSaveActions();
      setActiveTab('company');
      return;
    }
    setFieldErrors({});
    setSaveOk(false);
    setSaving(true);
    try {
      const res = (await api.updateSettings(merged)) as { data?: any };
      setSettings(res.data);
      savedSettingsRef.current = res.data;
      setSaveOk(true);
      setJustSaved(true);
      flash('Paramètres enregistrés.');
      toast('Paramètres enregistrés', 'success');
    } catch (e: any) {
      const msg = friendlyError(e, 'Impossible d’enregistrer les paramètres.');
      flash(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const TAB_TITLES: Record<string, string> = {
    profile: 'Mon profil',
    company: 'Société',
    attendance: 'Présence',
    payroll: 'Paie CNSS / AMO',
    fec: 'Plan comptable (FEC)',
    dunning: 'Relances impayés',
    legal: 'Légal & TVA',
    invoicing: 'Facturation',
    documents: 'Documents PDF',
    warehouse: 'Entrepôts',
    categories: 'Catégories',
    integrations: 'API & Clés',
    'provider-health': 'Intégrations / santé système',
    app: 'Mise à jour app',
    desktop: 'Application de bureau',
    admin: 'Administration',
    audit: 'Journal d’audit',
    agent: 'Atlas Agent',
    database: 'Base de données',
  };

  const canSaveSection =
    activeTab !== 'database' &&
    activeTab !== 'profile' &&
    activeTab !== 'admin' &&
    activeTab !== 'audit' &&
    activeTab !== 'integrations' &&
    activeTab !== 'desktop' &&
    activeTab !== 'categories' &&
    // payroll / fec / dunning ont leur propre bouton d'enregistrement
    activeTab !== 'payroll' &&
    activeTab !== 'fec' &&
    activeTab !== 'dunning';

  /* Unsaved changes lock the page: links, the sidebar and browser back cannot
     leave this section until « Enregistrer » or « Annuler ». */
  const [blockedNotice, setBlockedNotice] = useState(false);
  useEffect(() => {
    if (!settingsDirty || !canSaveSection) {
      setBlockedNotice(false);
      return undefined;
    }
    setPageGuard(() => {
      setBlockedNotice(true);
      bounceSaveActions();
    });
    return () => setPageGuard(null);
  }, [settingsDirty, canSaveSection, bounceSaveActions]);


  const loadPasskeys = async () => {
    setPasskeysLoading(true);
    try {
      const res = await api.listWebAuthnCredentials(true);
      setPasskeys(res.data || []);
    } catch (e: any) {
      flash(e?.message || 'Impossible de charger les clés', 'error');
    } finally {
      setPasskeysLoading(false);
    }
  };

  const addPasskey = async () => {
    setPasskeyAdding(true); setPasskeyMsg(null);
    try {
      const fp = await getCachedFingerprint().catch(() => 'none');
      const token = getToken();
      const optRes = await fetch(`${BASE}/api/auth/webauthn/register/options`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Fingerprint': fp, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ fingerprint: fp, device_type: 'desktop' }),
      });
      const optData: any = await optRes.json().catch(() => ({}));
      if (!optRes.ok) { setPasskeyMsg({ ok: false, text: optData.error || 'Impossible de démarrer l\'enregistrement.' }); return; }
      const reg = await registerWebAuthn(optData.options, 'platform');
      const verRes = await fetch(`${BASE}/api/auth/webauthn/register/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Fingerprint': fp, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          fingerprint: fp, credential_id: reg.credentialId, challenge: reg.challenge, credential: reg.credential, device_type: 'desktop',
          transports: reg.transports, device_label: getDeviceLabel(), label: getDeviceLabel(), device_info: getDeviceMeta(),
        }),
      });
      const verData: any = await verRes.json().catch(() => ({}));
      if (!verRes.ok) { setPasskeyMsg({ ok: false, text: verData.error || 'Échec de l\'enregistrement.' }); return; }
      setStoredBiometricCredentialId(reg.credentialId);
      setPasskeyMsg({ ok: true, text: 'Passkey ajoutée à cet appareil.' });
      await loadPasskeys();
    } catch (e: any) {
      setPasskeyMsg({ ok: false, text: e?.message || 'Enregistrement annulé.' });
    } finally { setPasskeyAdding(false); }
  };

  const renamePasskey = async (id: string, current: string) => {
    const label = await prompt({
      title: 'Renommer la clé / biométrie',
      message: 'Nouveau libellé affiché dans la liste des clés d’accès.',
      defaultValue: current || '',
      placeholder: 'Ex. Téléphone bureau',
      confirmLabel: 'Enregistrer',
    });
    if (label == null || !label.trim()) return;
    try {
      await api.renameWebAuthnCredential(id, label.trim());
      flash('Libellé mis à jour');
      toast('Libellé mis à jour', 'success');
      await loadPasskeys();
    } catch (e: any) {
      const msg = friendlyError(e, 'Impossible de renommer la clé.');
      flash(msg, 'error');
    }
  };

  const deletePasskey = async (id: string, label: string) => {
    const ok = await confirm({
      title: 'Supprimer la clé d’accès',
      message:
        `Supprimer « ${label || 'cette clé'} » du serveur ?\n\n` +
        'Elle ne pourra plus servir à la connexion web. Retirez-la aussi dans les réglages de l’appareil (mots de passe / clés d’accès) si elle reste listée.',
      confirmLabel: 'Supprimer',
      cancelLabel: 'Annuler',
      danger: true,
    });
    if (!ok) return;
    try {
      const res: any = await api.deleteWebAuthnCredential(id);
      const remaining = passkeys.map((k) => k.id).filter((x) => x && x !== id);
      const local = await removePasskeyLocally(id, remaining);
      setPasskeys((prev) => prev.filter((k) => k.id !== id));
      if (local.signaled) {
        flash(res?.message || 'Clé supprimée du site et signalée sur cet appareil');
        toast('Clé supprimée (site + appareil)', 'success');
      } else {
        flash(
          (res?.message || 'Clé supprimée du site.') +
            ' Sur cet appareil : ouvrez Réglages → Mots de passe / Clés d’accès et supprimez l’entrée Atlas si elle reste visible.',
        );
        toast('Supprimée du site — vérifiez l’appareil', 'success');
      }
      await loadPasskeys();
    } catch (e: any) {
      const msg = friendlyError(e, 'Impossible de supprimer la clé.');
      flash(msg, 'error');
    }
  };

  const passkeysLoaded = useRef(false);
  useEffect(() => {
    if (activeTab !== 'profile' || passkeysLoaded.current) return;
    passkeysLoaded.current = true;
    void loadPasskeys();
  }, [activeTab]);


  
  useEffect(() => {
    return subscribeUiPrefs(() => {
      setUiDensity(getDensity());
      setUiScaleState(getUiScale());
    });
  }, []);



  const officeSettings = canAccessCompanySettings();
  const adminSettings = canAccessAdminSettings() || isOwner;

  const tabs: { id: string; label: string; group: string; icon: string }[] = [
    { id: 'profile', label: 'Mon profil', group: 'Vous', icon: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z' },
    // v0.7.7 — onglet dédié Atlas Agent : visible par tous (mémoire perso), sections org gated
          { id: 'agent', label: 'Atlas Agent', group: 'Vous', icon: 'M12 8V4H8M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM2 14h2M20 14h2M15 13v2M9 13v2' },
    ...(desktopTabAvailable ? [{ id: 'desktop', label: 'Application de bureau', group: 'Vous', icon: 'M4 4h16v12H4zM8 20h8M12 16v4' }] : []),
    // stock / user: profile only — no company, legal, bank, warehouse, etc.
    ...(officeSettings ? [
      { id: 'company', label: 'Société', group: 'Entreprise', icon: 'M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6' },
      { id: 'attendance', label: 'Présence', group: 'Entreprise', icon: 'M12 8v4l3 3M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z' },
      ...(adminSettings ? [{ id: 'payroll', label: 'Paie CNSS / AMO', group: 'Entreprise', icon: 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6' }] : []),
      { id: 'fec', label: 'Plan comptable (FEC)', group: 'Entreprise', icon: 'M4 4h16v16H4zM8 8h8M8 12h8M8 16h5' },
      { id: 'legal', label: 'Légal', group: 'Entreprise', icon: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M9 13h6M9 17h4' },
      { id: 'invoicing', label: 'Facturation', group: 'Documents', icon: 'M8 2h8a2 2 0 0 1 2 2v16l-3-1.5L12 21l-3-1.5L6 20V4a2 2 0 0 1 2-2z' },
      { id: 'dunning', label: 'Relances impayés', group: 'Documents', icon: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' },
      { id: 'documents', label: 'PDF', group: 'Documents', icon: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6' },
      { id: 'warehouse', label: 'Entrepôts', group: 'Stock', icon: 'M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9z' },
      { id: 'categories', label: 'Catégories', group: 'Stock', icon: 'M4 6h16M4 12h16M4 18h10' },
    ] : []),
    ...(adminSettings ? [
      { id: 'database', label: 'Base de données', group: 'Admin', icon: 'M12 3c4.97 0 9 1.34 9 3s-4.03 3-9 3-9-1.34-9-3 4.03-3 9-3zM3 6v12c0 1.66 4.03 3 9 3s9-1.34 9-3V6M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3' },
      { id: 'integrations', label: 'API & Clés', group: 'Admin', icon: 'M2 18v3h3l2.27-2.27a6.96 6.96 0 0 0 9.4-9.4L21 4l-4-4-4.33 4.33a6.96 6.96 0 0 0-9.4 9.4L2 18zm11.45-6.55a2 2 0 1 0 2.83-2.83 2 2 0 0 0-2.83 2.83z' },
      ...(canViewProviderHealth ? [{ id: 'provider-health', label: 'Intégrations / santé système', group: 'Admin', icon: 'M22 12h-4l-3 9L9 3l-3 9H2' }] : []),
      { id: 'admin', label: 'Admin', group: 'Admin', icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8' },
      { id: 'audit', label: 'Journal d’audit', group: 'Admin', icon: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M9 13h6M9 17h4' },
    ] : []),
  ];



  if (needsCompanySettings && settingsLoadError && !settings && !loading) return (
    <div className="atlas-page atlas-settings" role="alert">
      <p>Impossible de charger les paramètres. Réessayez.</p>
      <button type="button" onClick={() => { setLoading(true); setSettingsRetry(n => n + 1); }}>Réessayer</button>
    </div>
  );
  if (needsCompanySettings && !settings) return (
    <div className="atlas-page atlas-settings">
      <h1 className="sr-only">Paramètres</h1>
      <PageSkeleton variant="settings" />
    </div>
  );
  const s = settings || {
    company_name: '', legal_form: '', address: '', city: '', postal_code: '', country: 'Morocco',
    phone: '', email: '', website: '', logo_url: '', default_notes: '', pdf_footer: '',
  };
  // normalize so form never crashes
  if (!settings) {
    /* still render form with empty defaults below via s */
  }


  // Force profile if current tab not allowed (e.g. stock user)
  if (!tabs.some((x) => x.id === activeTab)) {
    // can't call setState during render — use effect below
  }

  const reloadAdmin = async () => {
    try {
      const u = await api.getAdminUsers();
      setOwnerInfo(u.data?.owner);
      setAdminUsers(u.data?.users || []);
      const c = await api.getAdminConfig();
      setAdminConfig(c.data);
      await loadAuditPage(null, auditQ, true);
    } catch { /* ignore */ }
  };

  const createUser = () => {
    if (isDemoToken(getToken())) {
      setNewUserError('La création d’utilisateurs est indisponible en mode démo.');
      return;
    }
    if (!newUser.username.trim() || !newUser.password) {
      setNewUserError('Nom d\'utilisateur et mot de passe obligatoires.');
      return;
    }
    setNewUserError('');
    setPwTitle('Créer un utilisateur');
    setPendingAction(() => async (password: string) => {
      await api.createAdminUser({ ...newUser, confirm_password: password });
      flash('Utilisateur créé.');
      closeUserCreate();
      setPwOpen(false); setPendingAction(null);
      await reloadAdmin();
    });
    setPwOpen(true);
  };

  const deleteUser = async (id: number, _name: string) => {
    try {
      await api.deleteAdminUser(id, '');
      flash('Utilisateur supprimé.');
      await reloadAdmin();
    } catch (e: any) {
      flash(e?.message || 'Suppression impossible', 'error');
    }
  };


  const saveAdminConfig = () => {
    if (!adminConfig) return;
    setPwTitle('Enregistrer la configuration serveur');
    setPendingAction(() => async (password: string) => {
      await api.updateAdminConfig({
        confirm_password: password,
        webauthn_attestation: adminConfig.webauthn?.attestation,
        webauthn_user_verification: adminConfig.webauthn?.user_verification,
        webauthn_fido2_only: adminConfig.webauthn?.fido2_only,
      });
      flash('Configuration administrateur enregistrée.');
      setPwOpen(false); setPendingAction(null);
      await reloadAdmin();
    });
    setPwOpen(true);
  };


  const formatAuditActor = (row: any): { title: string; sub: string } => {
    const u = String(row.username || '').trim();
    const role = String(row.role || '').trim();
    const action = String(row.action || '');
    const detail = String(row.detail || '');
    if (u) {
      return { title: u, sub: roleLabel(row.role || '') || role || 'Utilisateur' };
    }
    if (action.startsWith('assist.') || /atlas.?agent|groq/i.test(detail)) {
      return { title: 'Atlas Agent', sub: 'Automatisation' };
    }
    if (/cron|schedule|alarm|system/i.test(action + detail) || action.includes('retention')) {
      return { title: 'Système', sub: 'Tâche planifiée' };
    }
    if (row.ip) {
      return { title: 'Inconnu', sub: `IP ${row.ip}` };
    }
    return { title: 'Système', sub: 'Processus interne' };
  };

  const auditPillTone = (action?: string): 'create' | 'update' | 'delete' | 'auth' | 'default' => {
    const a = String(action || '').toLowerCase();
    if (/delete|remove|revoke|cancel|fail|reject|block|error/.test(a)) return 'delete';
    if (/create|add|approve|register|restore|issue|import|complete/.test(a)) return 'create';
    if (/login|auth|passkey|2fa|otp|session|token/.test(a)) return 'auth';
    if (/update|edit|save|patch|set|lock|toggle/.test(a)) return 'update';
    return 'default';
  };

  return (
    <div className="atlas-page ac-dash ac-settings-bento">
      <h1 className="sr-only">{TAB_TITLES[activeTab] || 'Paramètres'}</h1>
      {strictOffline && (
        <section className="card" role="status" data-atlas-settings-offline="true" style={{ padding: 14, marginBottom: 12 }}>
          <strong>Mode hors ligne strict actif</strong>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--muted)' }}>
            Les contrôles cloud, la base de données distante, Atlas Agent et les mises à jour sont masqués.
            Désactivez le mode hors ligne dans « Application de bureau ».
          </p>
        </section>
      )}
      {Object.values(fieldErrors).find(Boolean) ? (
        <div className="save-error-inline" role="alert" style={{ marginBottom: 10 }}>
          {Object.values(fieldErrors).find(Boolean)}
        </div>
      ) : null}

      <section className="ac-metric-grid ac-settings-metrics" aria-label="État de la configuration">
        <article className="ac-metric">
          <span className="ac-metric-label">Section active</span>
          <strong className="ac-metric-val">{TAB_TITLES[activeTab] || 'Profil'}</strong>
          <span className="ac-metric-meta">{Object.keys(TAB_TITLES).length} espaces disponibles</span>
        </article>
        <article className="ac-metric">
          <span className="ac-metric-label">Compte actif</span>
          <strong className="ac-metric-val">{profileForm.display_name || profileData.fullName || 'Utilisateur'}</strong>
          <span className="ac-metric-meta">{profileForm.role || 'Compte'}</span>
        </article>
        <article className="ac-metric ac-settings-company-metric" data-settings-company-summary>
          <span className="ac-metric-label">Société</span>
          <strong className="ac-metric-val" data-company-name aria-live="polite">{typeof settings?.company_name === 'string' && settings.company_name.trim()
            ? settings.company_name.trim()
            : companySummaryStatus === 'loading' ? 'Chargement…' : companySummaryStatus === 'error' ? 'Indisponible' : companySummaryStatus === 'idle' ? 'Nom non chargé' : 'Nom à renseigner'}</strong>
          <span className="ac-metric-meta">{settings ? `${settings.currency || 'MAD'} · TVA ${settings.tax_rate ?? 20}%${companySummaryStatus === 'loading' ? ' · Actualisation…' : companySummaryStatus === 'error' ? ' · non actualisé' : ''}` : companySummaryStatus === 'error' ? 'Paramètres indisponibles' : companySummaryStatus === 'idle' ? 'Ouvrez Société pour actualiser' : companySummaryStatus === 'loading' ? 'Chargement des paramètres…' : 'Aucun nom renseigné'}</span>
        </article>
        <article className="ac-metric">
          <span className="ac-metric-label">Synchronisation</span>
          <strong className="ac-metric-val">
            {saving ? 'En cours…' : settingsDirty ? 'À enregistrer' : 'À jour'}
          </strong>
          <span className="ac-metric-meta">Version {APP_VERSION}</span>
        </article>
      </section>

      {/* Errors: one place only — success uses SaveFeedback; field/section errors below */}
      {saveMsgType === 'success' && saveMsg ? (
        <SaveFeedback message={saveMsg} type="success" />
      ) : null}

      <div className="settings-shell settings-shell--focus atlas-crm settings-page">
        <div className="settings-main settings-main--wide ac-bento-stack">
        {activeTab === 'profile' && isFeatureEnabled('editProfileModal') && (
        <>
        <div className="ac-settings-profile-bar">
          <div>
            <strong>{profileForm.display_name || profileData.fullName || 'Votre profil'}</strong>
            <span>{profileForm.email || profileData.email || profileForm.phone || 'Appuyez pour modifier'}</span>
          </div>
          <button type="button" className="secondary" onClick={() => setEditProfileOpen(true)}>
            Modifier le profil
          </button>
        </div>
        <div className="ac-settings-density-row" role="group" aria-label="Densité d’affichage">
          <div>
            <strong>Densité d’affichage</strong>
            <span>Compacte réduit boutons, champs, cartes, tableaux et la barre flottante.</span>
          </div>
          <div className="ac-dash-period-pills">
            {(['comfortable', 'compact'] as const).map((d) => (
              <button
                key={d}
                type="button"
                className="ac-seg-btn"
                aria-pressed={uiDensity === d}
                onClick={() => { setDensity(d); setUiDensity(d); }}
              >
                {d === 'comfortable' ? 'Confortable' : 'Compacte'}
              </button>
            ))}
          </div>
        </div>
        <div className="ac-settings-density-row">
          <div>
            <strong>Visite guidée</strong>
            <span>Produits, clients, factures, vente rapide, caisse et Atlas Agent, pas à pas. Démonstration uniquement : rien n’est ajouté à vos données.</span>
          </div>
          <button
            type="button"
            className="secondary"
            onClick={() => { restartOnboarding(); navigate('/dashboard'); }}
          >
            Revoir la visite guidée
          </button>
        </div>
        <EditProfile
          key={`ep-${profileForm.email}-${profileForm.display_name}-${profileForm.avatar_url}-${profileData.timezone}-${profileData.lastUpdated}`}
          isOpen={editProfileOpen}
          onClose={() => setEditProfileOpen(false)}
          initialData={{
            fullName: profileForm.display_name || profileData.fullName || '',
            email: (profileForm.email || profileData.email || '').trim(),
            timezone: profileData.timezone || 'Africa/Casablanca',
            workingHours: profileData.workingHours || '09:00 – 18:00',
            title: profileData.title || (profileForm.role === 'owner' ? 'Propriétaire' : ''),
            avatarUrl: profileForm.avatar_url || profileData.avatarUrl || '',
            lastUpdated: profileData.lastUpdated || '',
          }}
          onSave={async (data) => {
            // Saved in the database (D1 user_profile_prefs + profile). If the server
            // refuses, the error is shown in the dialog and nothing is faked locally.
            setProfileSaving(true);
            try {
              const requestToken = getToken();
              const r: any = await api.updateMe({
                display_name: data.fullName,
                email: data.email,
                avatar_url: data.avatarUrl,
                phone: profileForm.phone,
                notes: profileForm.notes,
                timezone: data.timezone,
                working_hours: data.workingHours,
                job_title: data.title,
              });
              if (getToken() !== requestToken) return;
              const saved = r?.data || {};
              setProfileData((prev) => profileDataFromServer({ ...saved, display_name: saved.display_name ?? data.fullName, email: saved.email ?? data.email }, prev));
              setProfileForm((prev) => ({
                ...prev,
                display_name: saved.display_name ?? data.fullName,
                email: saved.email ?? data.email,
                avatar_url: saved.avatar_url || data.avatarUrl || prev.avatar_url,
              }));
              setProfileCache({
                display_name: saved.display_name ?? data.fullName,
                avatar_url: saved.avatar_url || data.avatarUrl,
              });
              toast('Profil enregistré');
            } finally {
              setProfileSaving(false);
            }
          }}
        />
        </>
        )}


      {activeTab === 'database' && adminSettings && (
        <Suspense fallback={<SettingsPanelFallback title="Base de données" description="Chargement des contrôles de santé et des outils de diagnostic…" />}><DatabaseHealth onNavigate={(tab, id) => window.dispatchEvent(new CustomEvent('atlas-settings-go-anchor', { detail: { tab, id } }))} /></Suspense>
      )}

      {activeTab === 'provider-health' && canViewProviderHealth && <ProviderHealthPanel />}

      {activeTab === 'profile' && (
        <div className="ac-settings-profile">
          <section className="ac-panel profile-qr-section" aria-labelledby="profile-qr-title">
            <div className="profile-qr-heading"><div><h2 id="profile-qr-title">Connexion par QR</h2><p>Connectez un téléphone avec un code à usage unique.</p></div>
              <button type="button" className="secondary" aria-expanded={qrSectionOpen} aria-controls="profile-qr-content" onClick={() => setQrSectionOpen(open => !open)}>{qrSectionOpen ? 'Fermer' : 'Ouvrir'}</button>
            </div>
            <div id="profile-qr-content">{qrSectionOpen && <QrLoginPanel />}</div>
          </section>
          {!isFeatureEnabled('editProfileModal') && (
        <div className="ac-panel">
            <div className="ac-settings-panel-head">
              <div>
                <h2>Mon profil</h2>
                <span className="ac-settings-panel-sub">
                  Nom affiché, photo, téléphone et e-mail. L&apos;identifiant et le rôle se modifient uniquement côté administrateur.
                </span>
              </div>
            </div>
            <p className="ac-settings-info-note">
              Pour modifier votre <strong>identifiant</strong> ou votre <strong>rôle</strong>, contactez un administrateur.
            </p>
            <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap', marginBottom: 16 }}>
              <div style={{ textAlign: 'center' }}>
                {profileForm.avatar_url ? (
                  <button
                    type="button"
                    className="ac-image-preview-btn"
                    aria-label="Agrandir la photo de profil"
                    title="Cliquer pour agrandir"
                    onClick={() => setLightbox({ src: profileForm.avatar_url, name: profileForm.display_name || 'Photo de profil' })}
                  >
                    <img src={profileForm.avatar_url} alt="" width={72} height={72} style={{ borderRadius: 16, objectFit: 'cover', border: '1px solid var(--line)', display: 'block' }} />
                  </button>
                ) : (
                  <div className="ac-settings-avatar-fallback">
                    <DefaultAvatar />
                  </div>
                )}
              </div>
              <div style={{ flex: 1, minWidth: 240 }}>
                <div className="form-row" data-settings-anchor="profile_photo">
                  <label>Photo de profil</label>
                  <input
                    value={profileForm.avatar_url}
                    onChange={(e) => setProfileForm({ ...profileForm, avatar_url: e.target.value })}
                    placeholder="Collez une URL ou choisissez un fichier ci-dessous"
                  />
                </div>
                <label className="settings-file-label">
                  <span className="settings-file-btn">Choisir une image</span>
                  <span className="settings-file-hint">PNG, JPG ou WebP · max 400 Ko</span>
                  <input
                    type="file"
                    className="settings-file-input"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (f.size > 400000) { flash('Image trop lourde (max ~400 Ko).', 'error'); return; }
                      const reader = new FileReader();
                      reader.onload = () => setProfileForm({ ...profileForm, avatar_url: String(reader.result || '') });
                      reader.readAsDataURL(f);
                    }}
                  />
                </label>
              </div>
            </div>
            <div className="form-row" style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 160 }}>
                <label>Identifiant (lecture seule)</label>
                <input value={profileForm.username || ''} readOnly disabled style={{ opacity: 0.85 }} />
              </div>
              <div style={{ flex: 1, minWidth: 160 }}>
                <label>Rôle (lecture seule)</label>
                <input value={roleLabel(profileForm.role || '')} readOnly disabled style={{ opacity: 0.85 }} />
              </div>
            </div>
            <p style={{ fontSize: 12, color: 'var(--muted)', margin: '0 0 12px' }}>
              Identifiant et mot de passe : uniquement un administrateur peut les changer.
            </p>
            <div className="form-row" data-settings-anchor="display_name">
              <label>Nom affiché</label>
              <input
                value={profileForm.display_name}
                onChange={(e) => setProfileForm({ ...profileForm, display_name: e.target.value })}
                placeholder="Votre nom"
              />
            </div>
            <div className="form-row" data-settings-anchor="profile_email">
              <label>E-mail</label>
              <input
                type="email"
                value={profileForm.email}
                onChange={(e) => setProfileForm({ ...profileForm, email: e.target.value })}
                placeholder="vous@exemple.com"
              />
            </div>
            <div className="form-row" data-settings-anchor="profile_phone">
              <label>Téléphone</label>
              <input
                value={profileForm.phone}
                onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                placeholder="+212 …"
              />
            </div>
            <div className="form-row" data-settings-anchor="profile_notes">
              <label>Note personnelle (optionnel)</label>
              <textarea
                rows={2}
                value={profileForm.notes}
                onChange={(e) => setProfileForm({ ...profileForm, notes: e.target.value })}
                placeholder="Magasin Casa, horaires…"
              />
            </div>
            <button
              type="button"
              disabled={profileSaving}
              onClick={async () => {
                setProfileSaving(true);
                try {
                  const requestToken = getToken();
                  const res: any = await api.updateMe({
                    display_name: profileForm.display_name,
                    email: profileForm.email,
                    phone: profileForm.phone,
                    avatar_url: profileForm.avatar_url,
                    notes: profileForm.notes,
                  });
                  if (getToken() !== requestToken) return;
                  const d = res?.data || {};
                  setProfileForm((prev) => ({
                    ...prev,
                    display_name: d.display_name != null ? d.display_name : prev.display_name,
                    email: d.email != null ? d.email : prev.email,
                    phone: d.phone != null ? d.phone : prev.phone,
                    avatar_url: d.avatar_url != null ? d.avatar_url : prev.avatar_url,
                    notes: d.notes != null ? d.notes : prev.notes,
                  }));
                  setProfileCache({
                    display_name: d.display_name != null ? d.display_name : profileForm.display_name,
                    avatar_url: d.avatar_url != null ? d.avatar_url : profileForm.avatar_url,
                  });
                  // Refresh from server
                  try {
                    const me = await api.getMe();
                    if (getToken() !== requestToken) return;
                    const m = me.data || {};
                    setProfileForm((prev) => ({
                      ...prev,
                      display_name: m.display_name || prev.display_name,
                      email: m.email || '',
                      phone: m.phone || '',
                      avatar_url: m.avatar_url || '',
                      notes: m.notes || '',
                      username: m.username || prev.username,
                      role: m.role || prev.role,
                    }));
                    setProfileCache({
                      display_name: m.display_name || '',
                      avatar_url: m.avatar_url || '',
                      username: m.username,
                      role: m.role,
                    });
                  } catch { /* */ }
                  flash('Profil enregistré');
                } catch (e: any) {
                  flash(e?.message || 'Échec', 'error');
                } finally {
                  setProfileSaving(false);
                }
              }}
            >
              {profileSaving ? 'Enregistrement…' : 'Enregistrer le profil'}
            </button>
          </div>
          )}
          <section className="ac-panel ac-settings-security-card ac-settings-passkeys">
            <div className="ac-settings-panel-head">
              <div>
                <h2 data-settings-anchor="passkeys">Mes clés d&apos;accès</h2>
                <span className="ac-settings-panel-sub">Passkeys biométriques ou clés de sécurité enregistrées pour ce compte. La révocation côté Atlas n’efface pas nécessairement la passkey du trousseau de l’appareil.</span>
              </div>
            </div>
            <div className="ac-settings-passkey-actions">
              {isWebAuthnAvailable() && (
                <button type="button" className="secondary" style={{ padding: '6px 12px', fontSize: 13 }} disabled={passkeyAdding || passkeysLoading} onClick={() => addPasskey()}><TriageSave size={14} aria-hidden="true" />
                  {passkeyAdding ? 'Enregistrement…' : '+ Ajouter une passkey'}
                </button>
              )}
              <button type="button" className="secondary" style={{ padding: '6px 12px', fontSize: 13 }} disabled={passkeysLoading} onClick={() => loadPasskeys()}><TriageRefreshCw size={14} aria-hidden="true" />
                {passkeysLoading ? 'Chargement…' : 'Actualiser'}
              </button>
            </div>
            {passkeyMsg && (
              <p style={{ fontSize: 13, marginBottom: 10, color: passkeyMsg.ok ? 'var(--muted)' : '#b91c1c' }} role="status">{passkeyMsg.text}</p>
            )}
            {passkeysLoading && passkeys.length === 0 && (
              <DesktopTableSkeleton rows={3} cols={5} />
            )}
            {passkeys.length === 0 && !passkeysLoading && (
              <p style={{ fontSize: 13, color: 'var(--muted)' }}>Aucune clé enregistrée sur cet appareil. Utilisez « + Ajouter une passkey » (biométrie ou clé de sécurité), comme sur mobile.</p>
            )}
            {passkeys.length > 0 && (
              <div className="ac-passkey-table-wrap">
              <table className="ac-passkey-table">
                <thead>
                  <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                    <th style={{ padding: '6px 4px' }}>Appareil / biométrie</th>
                    <th style={{ padding: '6px 4px' }}>Type</th>
                    <th style={{ padding: '6px 4px' }}>Compte</th>
                    <th style={{ padding: '6px 4px' }}>Créée</th>
                    <th style={{ padding: '6px 4px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {passkeys.map((k) => (
                    <tr key={k.id} style={{ borderTop: '1px solid var(--line)' }}>
                      <td style={{ padding: '8px 4px' }}>
                        <strong>{k.display_label || k.label || 'Sans nom'}</strong>
                        {k.device_info ? (
                          <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2, maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {(() => { try { const d = typeof k.device_info === 'string' ? JSON.parse(k.device_info) : k.device_info; return d.model || d.os_version || d.label || ''; } catch { return ''; } })()}
                          </div>
                        ) : null}
                      </td>
                      <td style={{ padding: '8px 4px' }}>{k.device_type === 'platform' ? 'Biométrie / OS' : 'Clé sécurité'}</td>
                      <td style={{ padding: '8px 4px', color: 'var(--muted)' }}>{k.username || '—'}</td>
                      <td style={{ padding: '8px 4px', color: 'var(--muted)' }}>{(k.created_at || '').slice(0, 16).replace('T', ' ')}</td>
                      <td className="row-actions-cell" style={{ padding: '8px 4px' }}>
                        <button type="button" className="secondary" title="Renommer" aria-label={`Renommer ${k.label || 'cette clé'}`} data-tooltip="Renommer" onClick={() => renamePasskey(k.id, k.label || '')}><Pencil size={14} aria-hidden="true" /></button>
                        <TimedUndoDelete iconOnly width="34px" deleteLabel="Supprimer" undoLabel="Annuler" initialSeconds={10} onConfirm={() => void deletePasskey(k.id, k.label || '')} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </section>

          <section className="ac-panel ac-settings-security-card ac-settings-webauthn">
            <div className="ac-settings-panel-head">
              <div>
                <h2>Sécurité d&apos;accès (WebAuthn / FIDO2)</h2>
                <span className="ac-settings-panel-sub">Biométrie (Face ID, Touch ID, Windows Hello) et clés physiques (YubiKey et autres).</span>
              </div>
            </div>
            {adminConfig?.webauthn && (
              <>
                <div className="ac-settings-webauthn__fields">
                <div className="form-row ac-settings-webauthn__field" data-settings-anchor="webauthn">
                  <label>Type d&apos;attestation</label>
                  <Select
                    value={adminConfig.webauthn.attestation || 'none'}
                    onChange={(e) => setAdminConfig({
                      ...adminConfig,
                      webauthn: { ...adminConfig.webauthn, attestation: e.target.value },
                    })}
                  >
                    <option value="none">Aucune (recommandé)</option>
                    <option value="indirect">Indirecte (anonymisée)</option>
                    <option value="direct">Directe (certificat fabricant)</option>
                    <option value="enterprise">Entreprise (flotte gérée)</option>
                  </Select>
                </div>
                <div className="form-row ac-settings-webauthn__field">
                  <label>Exiger PIN / biométrie sur la clé</label>
                  <Select
                    value={adminConfig.webauthn.user_verification || 'preferred'}
                    onChange={(e) => setAdminConfig({
                      ...adminConfig,
                      webauthn: { ...adminConfig.webauthn, user_verification: e.target.value },
                    })}
                  >
                    <option value="required">Toujours exigé</option>
                    <option value="preferred">Préféré (défaut)</option>
                    <option value="discouraged">Désactivé si possible</option>
                  </Select>
                </div>
                </div>
                <label className="ac-settings-webauthn__toggle">
                  <input
                    type="checkbox"
                    checked={!!adminConfig.webauthn.fido2_only}
                    onChange={(e) => setAdminConfig({
                      ...adminConfig,
                      webauthn: { ...adminConfig.webauthn, fido2_only: e.target.checked },
                    })}
                  />
                  Préférer authentifiants certifiés FIDO2
                </label>
                <ul className="ac-settings-webauthn__notes">
                  {(adminConfig.webauthn.fido2_notes || []).map((n: string, i: number) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>

<button type="button" className="primary ac-settings-webauthn__save" onClick={saveAdminConfig}>
                  <ShieldCheck size={15} aria-hidden="true" /> Enregistrer la config WebAuthn
                </button>
              </>
            )}
          </section>

          {/* v0.7.7 — sécurité du compte (2FA, appareils connectés, compte) : sortie de l'onglet Agent */}
          <AccountSecurityPanel
            isOwner={(typeof getRole === 'function' ? getRole() : '') === 'owner'}
            role={typeof getRole === 'function' ? String(getRole() || '') : ''}
          />

          {/* v0.9.3 — Langue de l’interface : français, arabe (RTL), anglais */}
          <div className="ac-panel ac-settings-lang" id="settings-language">
            <div className="ac-settings-panel-head">
              <div>
                <h2>Langue</h2>
                <span className="ac-settings-panel-sub">Langue de l’interface, des documents et des e-mails.</span>
              </div>
            </div>
            <div className="ac-settings-lang-row">
              <span className="ac-settings-lang-current">
                <Languages size={16} strokeWidth={1.9} aria-hidden />
                <b className="notranslate" lang={uiLang} dir={langMeta(uiLang).dir}>{langMeta(uiLang).native}</b>
                <i>Langue actuelle</i>
              </span>
              <button type="button" className="ac-settings-lang-btn" onClick={() => setLangOpen(true)}>
                Changer de langue
              </button>
            </div>
          </div>
        </div>
      )}

{activeTab === 'company' && officeSettings && (
        <div className="ac-panel">
          <div className="ac-settings-panel-head">
            <div>
              <h2 data-settings-anchor="sec-company">Informations de la société</h2>
              <span className="ac-settings-panel-sub">
                Identité commerciale et coordonnées affichées sur vos devis, factures, reçus et rapports PDF.
              </span>
            </div>
          </div>


          <div className="grid grid-2">
            <div className="form-row" data-settings-anchor="company_name"><label>Nom de la société *</label><input className={fieldErrors.company_name ? 'field-error' : undefined} value={s.company_name || ''} onChange={(e) => { update('company_name', e.target.value); setFieldErrors((fe) => ({ ...fe, company_name: '' })); }} placeholder="Ex. A-F Marbre" /><span className="field-error-msg">{fieldErrors.company_name || ''}</span></div>
            <div className="form-row" data-settings-anchor="legal_form"><label>Forme juridique</label><input value={s.legal_form || ''} onChange={(e) => update('legal_form', e.target.value)} placeholder="SARL, SA, etc." /></div>
          </div>
          <div className="form-row" data-settings-anchor="company_address"><label>Adresse</label><input value={s.address || ''} onChange={(e) => update('address', e.target.value)} /></div>
          <div className="grid grid-3">
            <div className="form-row" data-settings-anchor="company_city"><label>Ville</label><input value={s.city || ''} onChange={(e) => update('city', e.target.value)} /></div>
            <div className="form-row" data-settings-anchor="company_postal"><label>Code postal</label><input value={s.postal_code || ''} onChange={(e) => update('postal_code', e.target.value)} /></div>
            <div className="form-row" data-settings-anchor="company_country"><label>Pays</label><input value={s.country || ''} onChange={(e) => update('country', e.target.value)} /></div>
          </div>
          <div className="grid grid-2">
            <div className="form-row" data-settings-anchor="company_contact"><label>Téléphone</label><input value={s.phone || ''} onChange={(e) => update('phone', e.target.value)} /></div>
            <div className="form-row"><label>E-mail</label><input type="email" value={s.email || ''} onChange={(e) => update('email', e.target.value)} /></div>
          </div>
          <div className="grid grid-2">
            <div className="form-row" data-settings-anchor="company_website"><label>Site web</label><input value={s.website || ''} onChange={(e) => update('website', e.target.value)} /></div>
            <div className="form-row" data-settings-anchor="company_logo"><label>URL du logo</label><input value={s.logo_url || ''} onChange={(e) => update('logo_url', e.target.value)} placeholder="https://..." /></div>
          </div>
          <div className="form-row"><label>Notes par défaut (factures)</label><textarea rows={2} value={s.notes || ''} onChange={(e) => update('notes', e.target.value)} /></div>
          <div className="form-row"><label>Pied de page des rapports PDF</label><textarea rows={2} value={s.report_footer || ''} onChange={(e) => update('report_footer', e.target.value)} placeholder="Ex. Document confidentiel — Atlas Commerce — Conservez ce rapport 10 ans (obligations comptables Maroc)" /></div>
        </div>
        )}


      
{activeTab === 'attendance' && officeSettings && (
        <div className="ac-panel">
          <div className="ac-settings-panel-head">
            <div>
              <h2>Présence, paie &amp; acomptes</h2>
              <span className="ac-settings-panel-sub">
                Toutes les règles du module présence : activation, retards, demi-journées, impact paie et acomptes.
              </span>
            </div>
          </div>

          <h3 className="ac-settings-section-title" style={{ marginTop: 4, paddingTop: 0, borderTop: 0 }}>Module</h3>
          <div className="atlas-settings-switches">
            <label className="atlas-settings-switch-row">
              <span className="atlas-settings-switch-copy"><strong id="attendance-enabled-title">Présence activée</strong></span>
              <input
                className="atlas-switch"
                type="checkbox"
                role="switch"
                aria-labelledby="attendance-enabled-title"
                checked={!!Number((settings as any)?.attendance_enabled)}
                onChange={(e) =>
                  editSettings((prev: any) => ({ ...prev, attendance_enabled: e.target.checked ? 1 : 0 }))
                }
              />
            </label>
            <label className="atlas-settings-switch-row">
              <span className="atlas-settings-switch-copy">
                <strong id="attendance-pay-title">Paie liée à la présence</strong>
                <span id="attendance-pay-description">Pénalités retard sur la paie suggérée</span>
              </span>
              <input
                className="atlas-switch"
                type="checkbox"
                role="switch"
                aria-labelledby="attendance-pay-title"
                aria-describedby="attendance-pay-description"
                checked={Number((settings as any)?.attendance_pay_use_presence ?? 1) === 1}
                onChange={(e) =>
                  editSettings((prev: any) => ({ ...prev, attendance_pay_use_presence: e.target.checked ? 1 : 0 }))
                }
              />
            </label>
          </div>
          <h3 style={{ fontSize: 15, marginTop: 24 }}>Horaires & pointage</h3>
          <div className="grid grid-2">
            <div className="form-row">
              <label>Seuil retard</label>
              <input
                type="text"
                placeholder="09:15"
                value={String((settings as any)?.attendance_late_threshold || '09:15')}
                onChange={(e) =>
                  editSettings((prev: any) => ({ ...prev, attendance_late_threshold: e.target.value }))
                }
              />
            </div>
            <div className="form-row">
              <label>Départ anticipé avant</label>
              <input
                type="text"
                placeholder="18:00"
                value={String((settings as any)?.attendance_early_threshold || '18:00')}
                onChange={(e) =>
                  editSettings((prev: any) => ({ ...prev, attendance_early_threshold: e.target.value }))
                }
              />
            </div>
            <div className="form-row">
              <label>Heures / jour ouvrable</label>
              <input
                type="number"
                min={1}
                max={24}
                step={0.5}
                value={Number((settings as any)?.attendance_workday_hours ?? 8)}
                onChange={(e) =>
                  editSettings((prev: any) => ({ ...prev, attendance_workday_hours: Number(e.target.value) }))
                }
              />
            </div>
            <div className="form-row">
              <label>Heures sup. au-delà de (h/j)</label>
              <input
                type="number"
                min={1}
                max={24}
                step={0.5}
                value={Number((settings as any)?.attendance_overtime_after_hours ?? (settings as any)?.attendance_workday_hours ?? 8)}
                onChange={(e) =>
                  editSettings((prev: any) => ({ ...prev, attendance_overtime_after_hours: Number(e.target.value) }))
                }
              />
            </div>
            <div className="form-row">
              <label>Majoration heures sup. (coeff.)</label>
              <input
                type="number"
                min={1}
                max={3}
                step={0.05}
                value={Number((settings as any)?.attendance_overtime_multiplier ?? 1.25)}
                onChange={(e) =>
                  editSettings((prev: any) => ({ ...prev, attendance_overtime_multiplier: Number(e.target.value) }))
                }
              />
            </div>
            <div className="form-row">
              <label>Demi-journée matin (HH:MM-HH:MM)</label>
              <input
                type="text"
                value={String((settings as any)?.attendance_half_morning || '09:00-13:00')}
                onChange={(e) =>
                  editSettings((prev: any) => ({ ...prev, attendance_half_morning: e.target.value }))
                }
              />
            </div>
            <div className="form-row">
              <label>Demi-journée après-midi</label>
              <input
                type="text"
                value={String((settings as any)?.attendance_half_afternoon || '14:00-18:00')}
                onChange={(e) =>
                  editSettings((prev: any) => ({ ...prev, attendance_half_afternoon: e.target.value }))
                }
              />
            </div>
          </div>

          <h3 style={{ fontSize: 15, marginTop: 24 }}>Paie liée à la présence</h3>
          <div className="grid grid-2">
            <div className="form-row">
              <label>Mode de calcul de la paie suggérée</label>
              <Select
                value={String((settings as any)?.attendance_pay_mode || 'presence')}
                onChange={(e) =>
                  editSettings((prev: any) => ({ ...prev, attendance_pay_mode: e.target.value }))
                }
              >
                <option value="presence">Jours travaillés (présent / retard / demi) — recommandé Maroc</option>
                <option value="calendar">Calendaire (jours écoulés du cycle)</option>
              </Select>
              <span className="muted" style={{ fontSize: 11 }}>
                Présent et retard = 1 jour · Demi = 0,5 · Absent = 0. Pas de retenue automatique « % retard ».
              </span>
            </div>
            <div className="form-row">
              <label className="atlas-settings-switch-row">
                <span className="atlas-settings-switch-copy">
                  <strong id="attendance-deduct-title">Retenir les minutes de retard (optionnel)</strong>
                  <span id="attendance-deduct-description">Après le seuil, les minutes sont converties en fraction de jour ouvrable (temps non travaillé).</span>
                </span>
                <input
                  className="atlas-switch"
                  type="checkbox"
                  role="switch"
                  aria-labelledby="attendance-deduct-title"
                  aria-describedby="attendance-deduct-description"
                  checked={Number((settings as any)?.attendance_minute_deduct) === 1}
                  onChange={(e) =>
                    editSettings((prev: any) => ({
                      ...prev,
                      attendance_minute_deduct: e.target.checked ? 1 : 0,
                    }))
                  }
                />
              </label>
            </div>
          </div>

          <h3 style={{ fontSize: 15, marginTop: 24 }}>Discipline (Code du travail)</h3>
          <p className="muted" style={{ fontSize: 12 }}>
            Pas d&apos;amende automatique. Compteur de retards sur le cycle → suggestion d&apos;avertissement / blâme
            (confirmation manuelle RH).
          </p>
          <div className="grid grid-2">
            <div className="form-row">
              <label>Retards → suggérer avertissement</label>
              <input
                type="number"
                min={1}
                max={30}
                value={Number((settings as any)?.attendance_warn_late_count ?? 3)}
                onChange={(e) =>
                  editSettings((prev: any) => ({
                    ...prev,
                    attendance_warn_late_count: Number(e.target.value),
                  }))
                }
              />
            </div>
            <div className="form-row">
              <label>Retards → suggérer blâme</label>
              <input
                type="number"
                min={1}
                max={60}
                value={Number((settings as any)?.attendance_blame_late_count ?? 6)}
                onChange={(e) =>
                  editSettings((prev: any) => ({
                    ...prev,
                    attendance_blame_late_count: Number(e.target.value),
                  }))
                }
              />
            </div>
          </div>

          <h3 style={{ fontSize: 15, marginTop: 24 }}>Acomptes (indépendant de la présence)</h3>
          <p className="muted" style={{ fontSize: 12 }}>
            Règles d’avance sur salaire selon le cycle de paie. Aucun seuil « 25% de présence » —
            uniquement les jours écoulés depuis le dernier paiement.
          </p>
          <div className="grid grid-2">
            <div className="form-row">
              <label>Cycle &lt; 14 j — max %</label>
              <input
                type="number"
                min={0}
                max={50}
                value={Number((settings as any)?.attendance_acompte_short_max_pct ?? 5)}
                onChange={(e) =>
                  editSettings((prev: any) => ({
                    ...prev,
                    attendance_acompte_short_max_pct: Number(e.target.value),
                  }))
                }
              />
            </div>
            <div className="form-row">
              <label>Mensuel — plafond sans justificatif %</label>
              <input
                type="number"
                min={0}
                max={50}
                value={Number((settings as any)?.attendance_acompte_monthly_max_pct ?? 15)}
                onChange={(e) =>
                  editSettings((prev: any) => ({
                    ...prev,
                    attendance_acompte_monthly_max_pct: Number(e.target.value),
                  }))
                }
              />
            </div>
            <div className="form-row">
              <label>Semaine 1 (≥7 j) %</label>
              <input
                type="number"
                min={0}
                max={50}
                value={Number((settings as any)?.attendance_acompte_week1_pct ?? 5)}
                onChange={(e) =>
                  editSettings((prev: any) => ({
                    ...prev,
                    attendance_acompte_week1_pct: Number(e.target.value),
                  }))
                }
              />
            </div>
            <div className="form-row">
              <label>Semaine 2 (≥14 j) % en plus</label>
              <input
                type="number"
                min={0}
                max={50}
                value={Number((settings as any)?.attendance_acompte_week2_pct ?? 5)}
                onChange={(e) =>
                  editSettings((prev: any) => ({
                    ...prev,
                    attendance_acompte_week2_pct: Number(e.target.value),
                  }))
                }
              />
            </div>
            <div className="form-row">
              <label>Semaine 3 (≥21 j) % en plus</label>
              <input
                type="number"
                min={0}
                max={50}
                value={Number((settings as any)?.attendance_acompte_week3_pct ?? 5)}
                onChange={(e) =>
                  editSettings((prev: any) => ({
                    ...prev,
                    attendance_acompte_week3_pct: Number(e.target.value),
                  }))
                }
              />
              <span className="muted" style={{ fontSize: 11 }}>
                Cycle &gt;14 j : justificatif obligatoire pour cette tranche
              </span>
            </div>
            <div className="form-row">
              <label>Semaine 4 (≥28 j, mensuel) % en plus</label>
              <input
                type="number"
                min={0}
                max={50}
                value={Number((settings as any)?.attendance_acompte_week4_pct ?? 5)}
                onChange={(e) =>
                  editSettings((prev: any) => ({
                    ...prev,
                    attendance_acompte_week4_pct: Number(e.target.value),
                  }))
                }
              />
              <span className="muted" style={{ fontSize: 11 }}>Justificatif obligatoire</span>
            </div>
          </div>
          <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
            14 j exact : seulement sem.1 + sem.2. Mensuel : max 15% sans preuve, +sem.4 avec note.
          </p>

          <p className="muted" style={{ fontSize: 12, marginTop: 16 }}>
            Paie suggérée = jours travaillés × taux journalier. Retard compte comme présent pour la paie ;
            le compteur sert à la discipline. Acompte cycle long : % sem.1 / sem.2 configurables ci-dessous.
          </p>

          <div style={{ marginTop: 16 }}>
            <button
              type="button"
              onClick={async () => {
                try {
                  const payload: any = {
                    attendance_enabled: Number((settings as any)?.attendance_enabled) ? 1 : 0,
                    attendance_pay_use_presence: Number((settings as any)?.attendance_pay_use_presence ?? 1) ? 1 : 0,
                    attendance_acompte_require_presence: Number(
                      (settings as any)?.attendance_acompte_require_presence ?? 1,
                    )
                      ? 1
                      : 0,
                    attendance_late_threshold: String((settings as any)?.attendance_late_threshold || '09:15'),
                    attendance_early_threshold: String((settings as any)?.attendance_early_threshold || '18:00'),
                    attendance_overtime_after_hours: Number((settings as any)?.attendance_overtime_after_hours ?? 8),
                    attendance_overtime_multiplier: Number((settings as any)?.attendance_overtime_multiplier ?? 1.25),
                    attendance_half_morning: String((settings as any)?.attendance_half_morning || '09:00-13:00'),
                    attendance_half_afternoon: String((settings as any)?.attendance_half_afternoon || '14:00-18:00'),
                    attendance_workday_hours: Number((settings as any)?.attendance_workday_hours ?? 8),
                    attendance_pay_mode: String((settings as any)?.attendance_pay_mode || 'presence'),
                    attendance_minute_deduct: Number((settings as any)?.attendance_minute_deduct) ? 1 : 0,
                    attendance_warn_late_count: Number((settings as any)?.attendance_warn_late_count ?? 3),
                    attendance_blame_late_count: Number((settings as any)?.attendance_blame_late_count ?? 6),
                    attendance_acompte_week1_pct: Number((settings as any)?.attendance_acompte_week1_pct ?? 5),
                    attendance_acompte_week2_pct: Number((settings as any)?.attendance_acompte_week2_pct ?? 5),
                    attendance_acompte_week3_pct: Number((settings as any)?.attendance_acompte_week3_pct ?? 5),
                    attendance_acompte_week4_pct: Number((settings as any)?.attendance_acompte_week4_pct ?? 5),
                    attendance_acompte_short_max_pct: Number(
                      (settings as any)?.attendance_acompte_short_max_pct ?? 5,
                    ),
                    attendance_acompte_monthly_max_pct: Number(
                      (settings as any)?.attendance_acompte_monthly_max_pct ?? 15,
                    ),
                  };
                  const res = (await api.updateSettings(payload)) as { data?: Record<string, any> };
                  if (res?.data) editSettings((prev: any) => ({ ...prev, ...res.data }));
                  flash('Règles de présence enregistrées');
                } catch (e: any) {
                  flash(e?.message || 'Erreur', 'error');
                }
              }}
            >
              Enregistrer toutes les règles
            </button>
          </div>
        </div>
      )}
{activeTab === 'payroll' && adminSettings && (
        <div className="atlas-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h2 style={{ margin: 0 }}>Barème paie Maroc (CNSS / AMO / IGR)</h2>
              <p className="muted" style={{ fontSize: 13, margin: '4px 0 0' }}>
                Barème indicatif pré-rempli — <strong>à vérifier avec votre comptable</strong> avant clôture de paie.
              </p>
            </div>
            <button
              type="button"
              className="secondary"
              onClick={async () => {
                try {
                  const r = await api.getPayrollSettings();
                  setPayrollRates(r.data);
                } catch (e: any) {
                  flash(e?.message || 'Chargement impossible', 'error');
                }
              }}
            >
              Charger les taux
            </button>
          </div>

          {!payrollRates ? (
            <div style={{ marginTop: 14 }}>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const r = await api.getPayrollSettings();
                    setPayrollRates(r.data);
                  } catch (e: any) {
                    flash(e?.message || 'Chargement impossible', 'error');
                  }
                }}
              >
                Afficher &amp; modifier les taux CNSS / AMO
              </button>
            </div>
          ) : (
            <div style={{ marginTop: 14 }}>
              <div className="grid grid-2">
                <div className="form-row">
                  <label>CNSS salarié (taux, ex: 0.0448 = 4,48 %)</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={payrollRates.cnss_emp_rate ?? 0.0448}
                    onChange={(e) => setPayrollRates((p: any) => ({ ...p, cnss_emp_rate: Number(e.target.value) }))}
                  />
                </div>
                <div className="form-row">
                  <label>Plafond CNSS mensuel (MAD)</label>
                  <input
                    type="number"
                    step="1"
                    value={payrollRates.cnss_ceiling ?? 6000}
                    onChange={(e) => setPayrollRates((p: any) => ({ ...p, cnss_ceiling: Number(e.target.value) }))}
                  />
                </div>
                <div className="form-row">
                  <label>CNSS patronale sociale plafonnée (ex: 0.0898)</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={payrollRates.cnss_employer_social_rate ?? 0.0898}
                    onChange={(e) => setPayrollRates((p: any) => ({ ...p, cnss_employer_social_rate: Number(e.target.value) }))}
                  />
                </div>
                <div className="form-row">
                  <label>CNSS patronale AF non plafonnée (ex: 0.064)</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={payrollRates.cnss_employer_af_rate ?? 0.064}
                    onChange={(e) => setPayrollRates((p: any) => ({ ...p, cnss_employer_af_rate: Number(e.target.value) }))}
                  />
                </div>
                <div className="form-row">
                  <label>TFP formation prof. employeur (ex: 0.016)</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={payrollRates.cnss_employer_tfp_rate ?? 0.016}
                    onChange={(e) => setPayrollRates((p: any) => ({ ...p, cnss_employer_tfp_rate: Number(e.target.value) }))}
                  />
                </div>
                <div className="form-row">
                  <label>AMO salarié (ex: 0.0226 = 2,26 %)</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={payrollRates.amo_emp_rate ?? 0.0226}
                    onChange={(e) => setPayrollRates((p: any) => ({ ...p, amo_emp_rate: Number(e.target.value) }))}
                  />
                </div>
                <div className="form-row">
                  <label>AMO patronale + solidarité (ex: 0.0411)</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={payrollRates.amo_employer_rate ?? 0.0411}
                    onChange={(e) => setPayrollRates((p: any) => ({ ...p, amo_employer_rate: Number(e.target.value) }))}
                  />
                </div>
                <div className="form-row">
                  <label>Frais professionnels (taux, ex: 0.25 = 25 %)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={payrollRates.prof_expenses_rate ?? 0.25}
                    onChange={(e) => setPayrollRates((p: any) => ({ ...p, prof_expenses_rate: Number(e.target.value) }))}
                  />
                </div>
                <div className="form-row">
                  <label>Plafond mensuel frais prof. (MAD)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={payrollRates.prof_expenses_monthly_cap ?? 2916.67}
                    onChange={(e) => setPayrollRates((p: any) => ({ ...p, prof_expenses_monthly_cap: Number(e.target.value) }))}
                  />
                </div>
              </div>
              <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
                Barème indicatif Maroc — <strong>à vérifier avec votre comptable</strong>.
              </p>
              <button
                type="button"
                disabled={payrollSaving}
                onClick={async () => {
                  setPayrollSaving(true);
                  try {
                    const res = await api.updatePayrollSettings(payrollRates);
                    setPayrollRates(res.data);
                    flash('Barème paie CNSS / AMO enregistré');
                  } catch (e: any) {
                    flash(e?.message || 'Erreur lors de la sauvegarde', 'error');
                  } finally {
                    setPayrollSaving(false);
                  }
                }}
              >
                {payrollSaving ? 'Enregistrement…' : 'Enregistrer le barème paie'}
              </button>
            </div>
          )}
        </div>
      )}
{activeTab === 'fec' && officeSettings && (
        <div className="atlas-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h2 style={{ margin: 0 }}>Plan comptable FEC (PCGE Maroc)</h2>
              <p className="muted" style={{ fontSize: 13, margin: '4px 0 0' }}>
                Comptes utilisés lors de l’export FEC (.zip). Extrait comptable non certifié jusqu’à validation par votre expert-comptable.
              </p>
            </div>
            <button
              type="button"
              className="secondary"
              onClick={async () => {
                try {
                  const res = await api.getAccountingAccounts();
                  setFecAccounts(res.data || []);
                } catch (e: any) {
                  flash(e?.message || 'Chargement impossible', 'error');
                }
              }}
            >
              Charger les comptes
            </button>
          </div>
          {!fecAccounts ? (
            <div style={{ marginTop: 14 }}>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await api.getAccountingAccounts();
                    setFecAccounts(res.data || []);
                  } catch (e: any) {
                    flash(e?.message || 'Chargement impossible', 'error');
                  }
                }}
              >
                Afficher &amp; configurer le plan comptable
              </button>
            </div>
          ) : (
            <div style={{ marginTop: 14 }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Clé</th>
                    <th>N° Compte</th>
                    <th>Libellé</th>
                  </tr>
                </thead>
                <tbody>
                  {fecAccounts.map((acc, idx) => (
                    <tr key={acc.account_key}>
                      <td><code>{acc.account_key}</code></td>
                      <td>
                        <input
                          value={acc.code}
                          onChange={(e) => {
                            const val = e.target.value;
                            setFecAccounts((prev) =>
                              (prev || []).map((x, i) => (i === idx ? { ...x, code: val } : x)),
                            );
                          }}
                        />
                      </td>
                      <td>
                        <input
                          value={acc.label}
                          onChange={(e) => {
                            const val = e.target.value;
                            setFecAccounts((prev) =>
                              (prev || []).map((x, i) => (i === idx ? { ...x, label: val } : x)),
                            );
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button
                type="button"
                style={{ marginTop: 12 }}
                disabled={fecSaving}
                onClick={async () => {
                  setFecSaving(true);
                  try {
                    const res = await api.updateAccountingAccounts(fecAccounts);
                    setFecAccounts(res.data || fecAccounts);
                    flash('Plan comptable FEC enregistré');
                  } catch (e: any) {
                    flash(e?.message || 'Erreur lors de la sauvegarde', 'error');
                  } finally {
                    setFecSaving(false);
                  }
                }}
              >
                {fecSaving ? 'Enregistrement…' : 'Enregistrer le plan comptable'}
              </button>
            </div>
          )}
        </div>
      )}
{activeTab === 'dunning' && officeSettings && (
        <div className="atlas-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h2 style={{ margin: 0 }}>Relances factures impayées</h2>
              <p className="muted" style={{ fontSize: 13, margin: '4px 0 0' }}>
                Relances automatiques par e-mail (cron 07h35) et liens WhatsApp directs (<code>wa.me</code>). Variables disponibles :{' '}
                <code>{'{{client}}'}</code>, <code>{'{{amount}}'}</code>, <code>{'{{due_date}}'}</code>, <code>{'{{invoice_number}}'}</code>, <code>{'{{ice}}'}</code>.
              </p>
            </div>
            <button
              type="button"
              className="secondary"
              onClick={async () => {
                try {
                  const res = await api.getDunningSettings();
                  setDunningCfg({
                    ...res.data,
                    stages_text: (res.data?.stages || ['D-3', 'D+1', 'D+7', 'D+15']).join(', '),
                  });
                } catch (e: any) {
                  flash(e?.message || 'Chargement impossible', 'error');
                }
              }}
            >
              Charger la config relances
            </button>
          </div>
          {!dunningCfg ? (
            <div style={{ marginTop: 14 }}>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await api.getDunningSettings();
                    setDunningCfg({
                      ...res.data,
                      stages_text: (res.data?.stages || ['D-3', 'D+1', 'D+7', 'D+15']).join(', '),
                    });
                  } catch (e: any) {
                    flash(e?.message || 'Chargement impossible', 'error');
                  }
                }}
              >
                Afficher &amp; configurer les relances
              </button>
            </div>
          ) : (
            <div style={{ marginTop: 14 }}>
              <div className="form-row" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <label style={{ margin: 0 }}>Relances automatiques activées</label>
                <input
                  type="checkbox"
                  checked={!!dunningCfg.enabled}
                  onChange={(e) => setDunningCfg((d: any) => ({ ...d, enabled: e.target.checked }))}
                />
              </div>
              <div className="form-row">
                <label>Calendrier des relances (séparé par des virgules, ex : D-3, D+1, D+7, D+15)</label>
                <input
                  value={dunningCfg.stages_text || ''}
                  onChange={(e) => setDunningCfg((d: any) => ({ ...d, stages_text: e.target.value }))}
                />
              </div>
              <div className="form-row">
                <label>Objet e-mail</label>
                <input
                  value={dunningCfg.email_subject_template || ''}
                  onChange={(e) => setDunningCfg((d: any) => ({ ...d, email_subject_template: e.target.value }))}
                />
              </div>
              <div className="form-row">
                <label>Modèle e-mail (français)</label>
                <textarea
                  rows={5}
                  value={dunningCfg.email_body_template || ''}
                  onChange={(e) => setDunningCfg((d: any) => ({ ...d, email_body_template: e.target.value }))}
                />
              </div>
              <div className="form-row">
                <label>Modèle WhatsApp (français)</label>
                <textarea
                  rows={3}
                  value={dunningCfg.whatsapp_template || ''}
                  onChange={(e) => setDunningCfg((d: any) => ({ ...d, whatsapp_template: e.target.value }))}
                />
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  disabled={dunningSaving}
                  onClick={async () => {
                    setDunningSaving(true);
                    try {
                      const stages = String(dunningCfg.stages_text || '')
                        .split(',')
                        .map((prev) => prev.trim().toUpperCase())
                        .filter(Boolean);
                      const res = await api.updateDunningSettings({
                        enabled: Boolean(dunningCfg.enabled),
                        stages,
                        email_subject_template: dunningCfg.email_subject_template,
                        email_body_template: dunningCfg.email_body_template,
                        whatsapp_template: dunningCfg.whatsapp_template,
                      });
                      setDunningCfg({
                        ...res.data,
                        stages_text: (res.data?.stages || []).join(', '),
                      });
                      flash('Configuration des relances enregistrée');
                    } catch (e: any) {
                      flash(e?.message || 'Erreur lors de la sauvegarde', 'error');
                    } finally {
                      setDunningSaving(false);
                    }
                  }}
                ><TriageSave size={14} aria-hidden="true" />
                  {dunningSaving ? 'Enregistrement…' : 'Enregistrer les relances'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={async () => {
                    try {
                      const res = await api.runDunningNow({ force: true });
                      flash(`Relances exécutées : ${res.data?.sent ?? 0} envoyée(s), ${res.data?.failed ?? 0} en échec`);
                    } catch (e: any) {
                      flash(e?.message || 'Erreur lors de l’exécution', 'error');
                    }
                  }}
                ><TriageCalendarDays size={14} aria-hidden="true" />
                  Exécuter maintenant
                </button>
              </div>
            </div>
          )}
        </div>
      )}
{activeTab === 'legal' && officeSettings && (
        <div className="ac-panel">
          <div className="ac-settings-panel-head">
            <div>
              <h2>Identifiants légaux et fiscaux</h2>
              <span className="ac-settings-panel-sub">
                ICE, IF, RC, patente, CNSS, TVA et durées de conservation légales des documents.
              </span>
            </div>
          </div>
          <div className="grid grid-2">
            <div className="form-row" data-settings-anchor="ice"><label>ICE / Identifiant</label><input value={s.ice || ''} onChange={(e) => update('ice', e.target.value)} /></div>
            <div className="form-row"><label>IF / Identifiant fiscal</label><input value={s.if_number || ''} onChange={(e) => update('if_number', e.target.value)} /></div>
          </div>
          <div className="grid grid-3">
            <div className="form-row"><label>RC / Registre commerce</label><input value={s.rc || ''} onChange={(e) => update('rc', e.target.value)} /></div>
            <div className="form-row"><label>Patente</label><input value={s.patente || ''} onChange={(e) => update('patente', e.target.value)} /></div>
            <div className="form-row"><label>CNSS / Sécurité sociale</label><input value={s.cnss || ''} onChange={(e) => update('cnss', e.target.value)} /></div>
          </div>
          <div className="grid grid-2">
            <div className="form-row"><label>Taux de TVA (%)</label><NumberField value={s.tax_rate ?? 0} onValueChange={(n) => update('tax_rate', n)} step="0.01" /></div>

          <h3 style={{ fontSize: 14, margin: '20px 0 12px', color: 'var(--muted)' }}>Documents & conservation</h3>
          <div className="grid grid-2">
            <div className="form-row">
              <label>Jours avant purge des documents annulés</label>
              <NumberField
                value={Number(s.retention_cancelled_days ?? 14)}
                onValueChange={(n) => update('retention_cancelled_days', Math.max(1, Math.min(365, n || 14)))}
                min={1}
                max={365}
              />
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>Factures / devis / achats / reçus déjà annulés uniquement. Les documents actifs ne sont jamais purgés.</span>
            </div>
            <div className="form-row">
              <label>Décimales affichées (prix)</label>
              <NumberField
                value={Number(s.price_decimals ?? 0)}
                onValueChange={(n) => update('price_decimals', Math.max(0, Math.min(2, n ?? 0)))}
                min={0}
                max={2}
              />
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>0 = arrondi à l’entier (115,79 → 116). Recommandé pour le commerce local.</span>
            </div>
          </div>
          
          <div className="grid grid-2" style={{ marginTop: 12 }}>
            <div className="form-row">
              <label>Durée de validité QR situation (jours)</label>
              <input
                type="number"
                min={7}
                max={365}
                value={Number(s.qr_situation_ttl_days ?? 90)}
                onChange={(e) => update('qr_situation_ttl_days', Number(e.target.value) || 90)}
              />
              <p style={{ fontSize: 12, color: 'var(--muted)' }}>Défaut 90 jours. Après expiration, le scan affiche « lien expiré ».</p>
            </div>
            <div className="form-row">
              <label>Rappel conservation données clients (jours)</label>
              <input
                type="number"
                min={365}
                max={3650}
                value={Number(s.client_data_retention_days ?? 1825)}
                onChange={(e) => update('client_data_retention_days', Number(e.target.value) || 1825)}
              />
              <p style={{ fontSize: 12, color: 'var(--muted)' }}>Rappel interne (ex. 5 ans). Appliquez votre politique CNDP.</p>
            </div>
          </div>
          <div className="ac-settings-subbox" style={{ marginTop: 12 }}>
            <p style={{ fontSize: 13, margin: 0, lineHeight: 1.45 }}>
              <strong>Équipe — reçus imprimés :</strong> les reçus avec QR situation sont des documents
              sensibles. Ne les laissez pas accessibles au public. En cas de perte, révoquez le jeton
              depuis la facture liée (admin) et réimprimez.
            </p>
          </div>
          <div className="form-row">
            <label>Note de bas de page documents (optionnel)</label>
            <textarea
              rows={2}
              value={s.document_footer_note || ''}
              onChange={(e) => update('document_footer_note', e.target.value)}
              placeholder="Laisser vide pour aucun texte légal automatique"
            />
          </div>
          <div className="form-row" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              id="show_legal_footer"
              checked={!!Number(s.show_legal_footer)}
              onChange={(e) => update('show_legal_footer', e.target.checked ? 1 : 0)}
            />
            <label htmlFor="show_legal_footer" style={{ margin: 0 }}>Afficher un bloc « Mentions légales » (désactivé par défaut)</label>
          </div>
            <div className="form-row"><label>Devise principale</label><input value={s.currency || 'MAD'} onChange={(e) => update('currency', e.target.value)} placeholder="MAD" /></div>
            <div className="form-row">
              <label>Devise secondaire (affichage)</label>
              <input value={s.secondary_currency || ''} onChange={(e) => update('secondary_currency', e.target.value)} placeholder="EUR (optionnel)" />
            </div>
            <div className="form-row">
              <label>Taux 1 {s.currency || 'MAD'} = ? secondaire</label>
              <input
                type="number"
                step="0.0001"
                value={s.secondary_currency_rate ?? ''}
                onChange={(e) => update('secondary_currency_rate', e.target.value === '' ? '' : Number(e.target.value))}
                placeholder="ex: 0.092"
              />
            </div>
          </div>
          <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: -8, marginBottom: 12 }}>
            Multi-devise léger : les montants restent en devise principale ; le taux sert d&apos;indication sur les écrans (pas de multi-GL).
          </p>
          <div className="form-row">
            <label>Format de date</label>
            <Select value={s.date_format || 'DD/MM/YYYY'} onChange={(e) => update('date_format', e.target.value)}>
              <option value="DD/MM/YYYY">JJ/MM/AAAA</option>
              <option value="MM/DD/YYYY">MM/JJ/AAAA</option>
              <option value="YYYY-MM-DD">AAAA-MM-JJ</option>
            </Select>
          </div>
        </div>
      )}


      {activeTab === 'invoicing' && officeSettings && (
        <div>
          <div className="ac-panel">
            <div className="ac-settings-panel-head">
              <div>
                <h2>Numérotation des documents (conformité Maroc)</h2>
                <span className="ac-settings-panel-sub">
                  Chaque type de document possède sa propre série continue (art. 145 CGI) sans interruption.
                </span>
              </div>
            </div>
            <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 16, lineHeight: 1.45 }}>
              Formats recommandés au Maroc : FA-2026-0001, DEV-2026-0001, REC-2026-0001, <strong>WR-2026-0001</strong> (remboursements / avoirs).
            </p>
            <div className="form-row" data-settings-anchor="numbering" style={{ marginBottom: 16 }}>
              <label>Style de numérotation</label>
              <Select
                value={s.numbering_style || 'prefix_year'}
                onChange={(e) => update('numbering_style', e.target.value)}
              >
                <option value="prefix_year">Préfixe + année + séquence (FA-2026-0001) — recommandé</option>
                <option value="prefix_year_slash">Préfixe / année / séquence (FA/2026/0001)</option>
                <option value="year_seq">Année + séquence (2026-0001)</option>
                <option value="year_slash">Année / séquence (2026/0001)</option>
                <option value="prefix_pad5">Préfixe + 5 chiffres (FA-00001)</option>
              </Select>
            </div>
            <div className="form-row" data-settings-anchor="number_pad" style={{ marginBottom: 16, maxWidth: 160 }}>
              <label>Nombre de chiffres (séquence)</label>
              <NumberField
                min={3}
                max={6}
                value={s.numbering_pad ?? 4}
                onValueChange={(n) => update('numbering_pad', Math.max(3, Math.min(6, n || 4)))}
              />
            </div>
            <div className="grid grid-3">
              <div className="form-row" data-settings-anchor="prefixes"><label>Préfixe factures de vente</label><input value={s.invoice_prefix || 'FA-'} onChange={(e) => update('invoice_prefix', e.target.value)} placeholder="FA-" /></div>
              <div className="form-row" data-settings-anchor="employee_prefix"><label>Préfixe employés</label><input value={s.employee_prefix || 'EMP-'} onChange={(e) => update('employee_prefix', e.target.value)} placeholder="EMP-" /></div>
              <div className="form-row"><label>Prochain n° employé</label><NumberField value={s.next_employee_number ?? 1} onValueChange={(n) => update('next_employee_number', n)} min={1} /></div>
              <div className="form-row" data-settings-anchor="prefix_quote"><label>Préfixe devis</label><input value={s.quote_prefix || 'DEV-'} onChange={(e) => update('quote_prefix', e.target.value)} placeholder="DEV-" /></div>
              <div className="form-row" data-settings-anchor="prefix_bill"><label>Préfixe factures d&apos;achat</label><input value={s.bill_prefix || 'ACH-'} onChange={(e) => update('bill_prefix', e.target.value)} placeholder="ACH-" /></div>
              <div className="form-row" data-settings-anchor="prefix_receipt"><label>Préfixe reçus</label><input value={s.receipt_prefix || 'REC-'} onChange={(e) => update('receipt_prefix', e.target.value)} placeholder="REC-" /></div>
              <div className="form-row" data-settings-anchor="prefix_wr">
                <label>Préfixe remboursements (WR / avoir)</label>
                <input value={s.credit_prefix || 'WR-'} onChange={(e) => update('credit_prefix', e.target.value)} placeholder="WR-" />
              </div>
              <div className="form-row" data-settings-anchor="prefix_qs">
                <label>Préfixe ventes rapides (caisse)</label>
                <input value={s.quick_sale_prefix || 'VR-'} onChange={(e) => update('quick_sale_prefix', e.target.value)} placeholder="VR-" />
              </div>
              <div className="form-row" data-settings-anchor="next_invoice"><label>Prochain n° facture</label><NumberField value={s.next_invoice_number ?? 1} onValueChange={(n) => update('next_invoice_number', n)} min={1} /></div>
              <div className="form-row" data-settings-anchor="next_quote"><label>Prochain n° devis</label><NumberField value={s.next_quote_number ?? 1} onValueChange={(n) => update('next_quote_number', n)} min={1} /></div>
              <div className="form-row" data-settings-anchor="next_invoice"><label>Prochain n° facture d&apos;achat</label><NumberField value={s.next_bill_number ?? 1} onValueChange={(n) => update('next_bill_number', n)} min={1} /></div>
              <div className="form-row"><label>Prochain n° reçu</label><NumberField value={s.next_receipt_number ?? 1} onValueChange={(n) => update('next_receipt_number', n)} min={1} /></div>
              <div className="form-row">
                <label>Prochain n° remboursement (WR)</label>
                <NumberField value={s.next_credit_number ?? 1} onValueChange={(n) => update('next_credit_number', n)} min={1} />
              </div>
              <div className="form-row">
                <label>Prochain n° vente rapide</label>
                <NumberField value={s.next_quick_sale_number ?? 1} onValueChange={(n) => update('next_quick_sale_number', n)} min={1} />
              </div>
            </div>
            <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 8 }}>
              Exemple vente rapide : {(s.quick_sale_prefix || 'VR-').replace(/[-/]+$/, '')}
              {(s.numbering_style || 'prefix_year') === 'prefix_pad5'
                ? String(s.next_quick_sale_number ?? 1).padStart(5, '0')
                : `-${new Date().getFullYear()}-${String(s.next_quick_sale_number ?? 1).padStart(Number(s.numbering_pad) || 4, '0')}`}
              {' · '}Exemple WR : {(s.credit_prefix || 'WR-').replace(/[-/]+$/, '')}
              {(s.numbering_style || 'prefix_year') === 'prefix_pad5'
                ? String(s.next_credit_number ?? 1).padStart(5, '0')
                : `-${new Date().getFullYear()}-${String(s.next_credit_number ?? 1).padStart(Number(s.numbering_pad) || 4, '0')}`}
            </p>
          </div>
          <div className="ac-panel">
            <div className="ac-settings-panel-head">
              <div>
                <h2>Clôture de période fiscale</h2>
                <span className="ac-settings-panel-sub">
                  Verrouille la création de factures, avoirs WR et achats jusqu&apos;au mois inclus (YYYY-MM).
                </span>
              </div>
            </div>
            <PeriodLockPanel />
          </div>
          <DocPreviewPanel />
        </div>
      )}


      {activeTab === 'documents' && officeSettings && (
        <div>
          <div className="ac-panel">
            <div className="ac-settings-panel-head">
              <div>
                <h2>Personnalisation PDF / impression</h2>
                <span className="ac-settings-panel-sub">
                  Options appliquées aux factures, devis, achats et reçus (impression et PDF).
                </span>
              </div>
            </div>
            <div className="atlas-settings-switches" style={{ marginBottom: 16 }}>
              {[
                { key: 'pdf_show_logo', label: 'Afficher le logo', def: true },
                { key: 'pdf_show_qr', label: 'Afficher les QR de vérification', def: true },
                { key: 'qr_client_situation', label: 'QR situation sur TOUS les reçus (défaut OFF — préférez l’activer par reçu)', def: false },


                { key: 'pdf_show_bank', label: 'Afficher RIB / banque', def: true },
                { key: 'pdf_show_stamp', label: 'Afficher signature & cachet', def: true },
                { key: 'pdf_show_promo', label: 'Afficher la ligne Promo / remise', def: true },
              ].map((opt) => (
                <label key={opt.key} className="atlas-settings-switch-row">
                  <span className="atlas-settings-switch-copy"><strong>{opt.label}</strong></span>
                  <input
                    className="atlas-switch"
                    type="checkbox"
                    role="switch"
                    checked={s[opt.key] === undefined || s[opt.key] === null || s[opt.key] === '' ? opt.def : !!Number(s[opt.key])}
                    onChange={(e) => update(opt.key, e.target.checked ? 1 : 0)}
                  />
                </label>
              ))}
            </div>
            <div className="grid grid-2">
              <div className="form-row" data-settings-anchor="pdf_accent">
                <label>Couleur d’accent (hex)</label>
                <input
                  value={s.pdf_accent_color || '#1a1814'}
                  onChange={(e) => update('pdf_accent_color', e.target.value)}
                  placeholder="#1a1814"
                />
              </div>
              <div className="form-row" data-settings-anchor="pdf_footer">
                <label>Texte bas de page PDF</label>
                <input
                  value={s.pdf_footer_text || s.document_footer_note || ''}
                  onChange={(e) => update('pdf_footer_text', e.target.value)}
                  placeholder="Optionnel — laissez vide pour aucun texte"
                />
              </div>
            </div>
          </div>
          <div className="card" style={{ marginBottom: 16 }}>
            <h2 style={{ fontSize: 16, marginBottom: 8 }}>Signature et cachet société</h2>
            <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 14 }}>
              Ajoutez une image PNG/JPG (ou data URL) de votre signature manuscrite et de votre cachet.
              Elles apparaissent sur les <strong>factures</strong> et <strong>reçus</strong> (pas sur les devis).
            </p>
            <div className="form-row" data-settings-anchor="pdf_signature">
              <label>Signature société (URL ou data:image/png;base64,…)</label>
              <input
                value={s.company_signature_url || ''}
                onChange={(e) => update('company_signature_url', e.target.value)}
                placeholder="https://… ou collez une data URL"
              />
            </div>
            <div className="form-row">
              <label>Importer une signature (fichier image)</label>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  if (f.size > 400000) { flash('Fichier trop volumineux (max ~400 Ko).', 'error'); return; }
                  const reader = new FileReader();
                  reader.onload = () => update('company_signature_url', String(reader.result || ''));
                  reader.readAsDataURL(f);
                }}
              />
            </div>
            {settings.company_signature_url && (
              <div style={{ marginBottom: 16 }}>
                <button
                  type="button"
                  className="ac-image-preview-btn ac-image-preview-btn--doc"
                  aria-label="Agrandir la signature"
                  title="Cliquer pour agrandir"
                  onClick={() => setLightbox({ src: settings.company_signature_url, name: 'Signature de l’entreprise' })}
                >
                  <img src={settings.company_signature_url} alt="Signature" style={{ maxHeight: 72, display: 'block' }} />
                </button>
              </div>
            )}
            <div className="form-row" data-settings-anchor="pdf_stamp">
              <label>Cachet / tampon (URL ou data URL)</label>
              <input
                value={s.company_stamp_url || ''}
                onChange={(e) => update('company_stamp_url', e.target.value)}
                placeholder="https://… ou collez une data URL"
              />
            </div>
            <div className="form-row" data-settings-anchor="pdf_stamp">
              <label>Importer un cachet (fichier image)</label>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  if (f.size > 400000) { flash('Fichier trop volumineux (max ~400 Ko).', 'error'); return; }
                  const reader = new FileReader();
                  reader.onload = () => update('company_stamp_url', String(reader.result || ''));
                  reader.readAsDataURL(f);
                }}
              />
            </div>
            {settings.company_stamp_url && (
              <div>
                <button
                  type="button"
                  className="ac-image-preview-btn ac-image-preview-btn--doc"
                  aria-label="Agrandir le cachet"
                  title="Cliquer pour agrandir"
                  onClick={() => setLightbox({ src: settings.company_stamp_url, name: 'Cachet / tampon de l’entreprise' })}
                >
                  <img src={settings.company_stamp_url} alt="Cachet" style={{ maxHeight: 88, display: 'block' }} />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      
      {activeTab === 'warehouse' && officeSettings && (
        <div>
          <div className="ac-panel">
            <div className="ac-settings-panel-head">
              <div>
                <h2>Multi-entrepôts</h2>
                <span className="ac-settings-panel-sub">
                  Suivi des quantités par emplacement. Gérez les entrepôts dans Ops stock → Emplacements.
                </span>
              </div>
            </div>
            <div className="form-row">
              <label>
                <input
                  type="checkbox"
                  checked={!!Number(s.multi_warehouse ?? 1)}
                  onChange={(e) => update('multi_warehouse', e.target.checked ? 1 : 0)}
                />{' '}
                Multi-entrepôts activé
              </label>
            </div>
            <div className="form-row" data-settings-anchor="sales_location">
              <label>ID emplacement ventes (sales_location_id)</label>
              <NumberField
                value={Number(s.sales_location_id || 0)}
                onValueChange={(n) => update('sales_location_id', n || null)}
                min={0}
              />
              <span className="field-hint" style={{ color: 'var(--muted)' }}>
                Laisser 0 = utiliser l&apos;emplacement marqué « défaut » dans Ops stock.
              </span>
            </div>
            <div className="form-row" data-settings-anchor="purchase_location">
              <label>ID emplacement achats (purchase_location_id)</label>
              <NumberField
                value={Number(s.purchase_location_id || 0)}
                onValueChange={(n) => update('purchase_location_id', n || null)}
                min={0}
              />
            </div>
            <p style={{ fontSize: 12, color: 'var(--muted)' }}>
              Gérez la liste des entrepôts (code MAG, RES, …) dans <strong>Ops stock → Emplacements</strong>.
            </p>
          </div>
          <div className="ac-panel">
            <div className="ac-settings-panel-head">
              <div>
                <h2>Méthode de valorisation des stocks</h2>
                <span className="ac-settings-panel-sub">
                  Règle de calcul du coût unitaire et de la valeur totale du stock.
                </span>
              </div>
            </div>
            <div className="form-row" data-settings-anchor="valuation">
              <label>Méthode</label>
              <Select
                value={s.inventory_valuation_method || 'average'}
                onChange={(e) => update('inventory_valuation_method', e.target.value)}
              >
                {VALUATION_METHOD_OPTIONS.map((o) => (
                  <option key={o.code} value={o.code}>{o.label}</option>
                ))}
              </Select>
            </div>
            <p style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.45 }}>
              {(VALUATION_METHOD_OPTIONS.find((o) => o.code === (s.inventory_valuation_method || 'average')) || VALUATION_METHOD_OPTIONS[0]).help}
            </p>
          </div>
        </div>
      )}

      {activeTab === 'categories' && officeSettings && (
        <div className="ac-panel ac-settings-catalog">
          <div className="ac-settings-panel-head">
            <div>
              <h2>Catégories de produits &amp; unités</h2>
              <span className="ac-settings-panel-sub">
                Classement du catalogue, regroupement des rapports PDF et gestion des unités de mesure.
              </span>
            </div>
          </div>
          {catalogStatus === 'loading' && <p role="status" aria-busy="true">Chargement des catégories et unités…</p>}
          {catalogStatus === 'error' && <div role="alert"><p>Impossible de charger les catégories et unités.</p><button type="button" onClick={() => setCatalogRetry(n => n + 1)}>Réessayer</button></div>}
          {catalogStatus === 'ready' && <>
          {categoryDialogOpen && <SettingsUserDialog titleId="category-dialog-title" dismissDisabled={catSaving} onClose={closeCategoryDialog}>
          <h2 id="category-dialog-title">{editingCat ? 'Modifier la catégorie' : 'Ajouter une catégorie'}</h2>
          <div style={{ display: 'flex', gap: 10, flexDirection: 'column', marginTop: 16 }}>
            <CatalogNames kind="category" value={catNames} onChange={setCatNames} disabled={catSaving} />
            <label htmlFor="category-dialog-description">Description (optionnel)</label>
            <input
              id="category-dialog-description"
              placeholder="Description (optionnel)"
              value={catDesc}
              onChange={(e) => setCatDesc(e.target.value)}
            />
            {catalogDialogError && <p role="alert">{catalogDialogError}</p>}
            <div className="catalog-dialog-actions">
            <button type="button" className="secondary" disabled={catSaving} onClick={closeCategoryDialog}><SweepX size={14} aria-hidden="true" />Annuler</button>
            <button
              type="button"
              disabled={catSaving}
              onClick={async () => {
                const name = catNames.fr.trim() || catNames.en.trim() || catNames.ar.trim();
                if (!name) { setCatalogDialogError('Nom obligatoire.'); return; }
                const names = { name_fr: catNames.fr.trim(), name_en: catNames.en.trim(), name_ar: catNames.ar.trim() };
                setCatalogDialogError('');
                setCatSaving(true);
                try {
                  if (editingCat?.id) {
                    await api.updateCategory(editingCat.id, { name: editingCat.name, ...names, description: catDesc });
                    flash('Catégorie mise à jour.');
                    setEditingCat(null);
                  } else {
                    await api.createCategory({ name, ...names, description: catDesc });
                    flash('Catégorie créée.');
                  }
                  closeCategoryDialog();
                  try {
                    const r = await api.getCategories();
                    setCategories(r.data || []);
                  } catch { toast('Enregistré, mais actualisation des catégories impossible. Actualisez la page.', 'error'); }
                } catch (e: any) { setCatalogDialogError(e.message || 'Enregistrement impossible.'); }
                finally { setCatSaving(false); }
              }}
            ><TriageSave size={14} aria-hidden="true" />
              {catSaving ? '…' : editingCat ? 'Enregistrer' : '+ Ajouter'}
            </button>
            </div>
          </div></SettingsUserDialog>}
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Nom</th><th>Description</th><th>Source</th><th className="catalog-add-cell"><button type="button" data-visual-review="category-create" onClick={() => { closeCategoryDialog(); setCategoryDialogOpen(true); }}>+ Ajouter une catégorie</button></th></tr>
              </thead>
              <tbody>
                {categories.map((cat: any) => (
                  <tr key={cat.id ?? cat.name}>
                    <td><strong data-user-data dir="auto">{cat[`name_${uiLang}`] || (DEFAULT_CATEGORIES.some((d) => d.name === cat.name && d.description === cat.description) ? translate(cat.name, uiLang) : cat.name)}</strong></td>
                    <td data-user-data dir="auto" style={{ color: 'var(--muted)', fontSize: 13 }}>{DEFAULT_CATEGORIES.some((d) => d.name === cat.name && d.description === cat.description) ? translate(cat.description, uiLang) : cat.description || '—'}</td>
                    <td style={{ fontSize: 12 }}>{cat.from_products ? 'Utilisée sur produits' : 'Définie'}</td>
                    <td className="row-actions-cell">
                      {cat.id ? (
                        <button
                          type="button"
                          className="secondary"
                          data-visual-review="category-edit"
                          title="Modifier"
                          aria-label={`Modifier ${cat.name || 'cette catégorie'}`}
                          data-tooltip="Modifier"
                          onClick={() => {
                            setEditingCat(cat);
                            setCategoryDialogOpen(true);
                            setCatNames({ fr: cat.name_fr || (cat.name_en || cat.name_ar ? '' : cat.name || ''), en: cat.name_en || '', ar: cat.name_ar || '' });
                            setCatDesc(cat.description || '');
                          }}
                        >
                          <Pencil size={14} aria-hidden="true" />
                        </button>
                      ) : null}
                      <TimedUndoDelete iconOnly width="34px"
                        deleteLabel="Supprimer"
                        undoLabel="Annuler"
                        initialSeconds={10}
                        onConfirm={async () => {
                          try {
                            await api.deleteCategory(cat.id || 'by-name', '', cat.name);
                            flash('Catégorie supprimée.');
                            try { const r = await api.getCategories(); setCategories(r.data || []); }
                            catch { toast('Supprimé, mais actualisation des catégories impossible. Actualisez la page.', 'error'); }
                          } catch (err: any) {
                            flash(err?.message || 'Suppression impossible', 'error');
                          }
                        }}
                      />
                    </td>
                  </tr>
                ))}
                {!categories.length && (
                  <tr><td colSpan={4} className="empty">Aucune catégorie. Ajoutez-en une ou assignez-en une sur un produit.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          <h2 style={{ fontSize: 16, margin: '24px 0 8px' }}>Unités de mesure</h2>
          <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 12 }}>
            Ex. unité, kg, carton — modifiables et supprimables par l&apos;admin.
          </p>
          {unitDialogOpen && <SettingsUserDialog titleId="unit-dialog-title" dismissDisabled={catSaving} onClose={closeUnitDialog}>
          <h2 id="unit-dialog-title">{editingUnit ? 'Modifier l’unité' : 'Ajouter une unité'}</h2>
          <div style={{ display: 'flex', gap: 10, flexDirection: 'column', marginTop: 16 }}>
            <CatalogNames kind="unit" value={unitNames} onChange={setUnitNames} disabled={catSaving} />
            {catalogDialogError && <p role="alert">{catalogDialogError}</p>}
            <div className="catalog-dialog-actions">
            <button type="button" className="secondary" disabled={catSaving} onClick={closeUnitDialog}><SweepX size={14} aria-hidden="true" />Annuler</button>
            <button type="button" disabled={catSaving} onClick={async () => {
              const name = unitNames.fr.trim() || unitNames.en.trim() || unitNames.ar.trim();
              if (!name) { setCatalogDialogError('Nom obligatoire.'); return; }
              const names = { name_fr: unitNames.fr.trim(), name_en: unitNames.en.trim(), name_ar: unitNames.ar.trim() };
              setCatalogDialogError('');
              setCatSaving(true);
              try {
                if (editingUnit?.id) {
                  await api.updateUnit(editingUnit.id, { name: editingUnit.name, ...names });
                  flash('Unité mise à jour.');
                  setEditingUnit(null);
                } else {
                  await api.createUnit({ name, ...names });
                  flash('Unité créée.');
                }
                closeUnitDialog();
                try {
                  const r = await api.getUnits();
                  setUnits(r.data || []);
                } catch { toast('Enregistré, mais actualisation des unités impossible. Actualisez la page.', 'error'); }
              } catch (e: any) { setCatalogDialogError(e.message || 'Enregistrement impossible.'); }
              finally { setCatSaving(false); }
            }}><TriageSave size={14} aria-hidden="true" />{editingUnit ? 'Enregistrer' : '+ Ajouter unité'}</button>
            </div>
          </div></SettingsUserDialog>}
          <div className="table-wrap">
            <table>
              <thead><tr><th>Nom</th><th className="catalog-add-cell"><button type="button" data-visual-review="unit-create" onClick={() => { closeUnitDialog(); setUnitDialogOpen(true); }}>+ Ajouter unité</button></th></tr></thead>
              <tbody>
                {units.map((u: any) => (
                  <tr key={u.id ?? u.name}>
                    <td><strong data-user-data dir="auto">{u[`name_${uiLang}`] || (DEFAULT_UNITS.some((d) => d.name === u.name && d.symbol === u.symbol) ? translate(u.name, uiLang) : u.name)}</strong></td>
                    <td className="row-actions-cell">
                      {u.id ? (
                          <button type="button" className="secondary" data-visual-review="unit-edit" title="Modifier" aria-label={`Modifier ${u.name || 'cette unité'}`} data-tooltip="Modifier"
                            onClick={() => { setEditingUnit(u); setUnitNames({ fr: u.name_fr || (u.name_en || u.name_ar ? '' : u.name || ''), en: u.name_en || '', ar: u.name_ar || '' }); setUnitDialogOpen(true); }}><Pencil size={14} aria-hidden="true" /></button>
                      ) : null}
                          <TimedUndoDelete iconOnly width="34px"
                            deleteLabel="Supprimer"
                            undoLabel="Annuler"
                            initialSeconds={10}
                            onConfirm={async () => {
                              try {
                                await api.deleteUnit(u.id || 'by-name', '', u.name);
                                flash('Unité supprimée.');
                                try { const r = await api.getUnits(); setUnits(r.data || []); }
                                catch { toast('Supprimé, mais actualisation des unités impossible. Actualisez la page.', 'error'); }
                              } catch (err: any) {
                                flash(err?.message || 'Suppression impossible', 'error');
                              }
                            }}
                          />

                    </td>
                  </tr>
                ))}
                {!units.length && <tr><td colSpan={2} className="empty">Aucune unité.</td></tr>}
              </tbody>
            </table>
          </div>
          </>}
        </div>
      )}

      
      
      {activeTab === 'app' && (canAccessAdminSettings() || isOwner) && (
        <div>
          <AppUpdatePanel />
        </div>
      )}

      {activeTab === 'desktop' && desktopTabAvailable && (
        <div data-atlas-settings-panel="desktop">
          {desktopBridgeAvailable && <DesktopAppSettings />}
          {!strictOffline && <DesktopWebCoreUpdateSection />}
        </div>
      )}

      {activeTab === 'audit' && (canAccessAdminSettings() || isOwner) && journalMode === 'pending' && <div role="status" aria-label="Chargement du journal"><DesktopTableSkeleton rows={3} cols={4} /></div>}
      {activeTab === 'audit' && (canAccessAdminSettings() || isOwner) && journalMode === 'error' && <div role="alert"><p>Impossible de charger le journal. Réessayez.</p><button type="button" onClick={() => setJournalModeRetry((n) => n + 1)}>Réessayer</button></div>}
      {activeTab === 'audit' && (canAccessAdminSettings() || isOwner) && journalMode === 'r2' && <Suspense fallback={panelLoading}><ApiLogPanel range={auditRange} forceR2 /></Suspense>}
      {activeTab === 'audit' && (canAccessAdminSettings() || isOwner) && (journalMode === 'legacy' || journalMode === 'supabase') && (() => {
        const rangeLabels: Record<'24h' | '7d' | '30d' | 'all', string> = {
          '24h': '24 dernières heures',
          '7d': '7 derniers jours',
          '30d': '30 derniers jours',
          all: 'Tout l’historique',
        };
        const rangeShort: Record<'24h' | '7d' | '30d' | 'all', string> = {
          '24h': '24 h',
          '7d': '7 j',
          '30d': '30 j',
          all: 'Tout',
        };
        const rangePrev: Record<'24h' | '7d' | '30d' | 'all', string> = {
          '24h': 'les 24 h précédentes',
          '7d': 'les 7 jours précédents',
          '30d': 'les 30 jours précédents',
          all: 'tout l’historique',
        };
        const days = ((auditStats?.by_day as any[]) || []).slice(-14);
        const dayMax = Math.max(1, ...days.map((d: any) => Number(d.n || 0)));
        const topActions = (auditStats?.top_actions as any[]) || [];
        const actMax = Math.max(1, ...topActions.map((a: any) => Number(a.n || 0)));
        const topAct = topActions[0];
        const hasFilters = Boolean(auditQ.trim() || auditAction || auditRange !== '7d');

        return (
          <div className="audit-panel settings-audit-full ac-audit-stack">
            {journalView !== 'api' && <div className="page-header ac-page-header dock-page-header">
              <TopPageActions enabled={false}>
                <button type="button" className="secondary" title="Actualiser" aria-label="Actualiser" disabled={auditLoading} onClick={() => void loadAuditPage(null, auditQ, true)}><RefreshCw size={15} aria-hidden="true" /><span className="tpa-label">Actualiser</span></button>
                <button type="button" className="secondary" title="Export CSV" aria-label="Export CSV" disabled={auditLoading || journalMode === 'supabase'} onClick={async () => { try { await api.exportAuditLog('csv', 500); flash('Export CSV téléchargé.'); } catch (e: any) { flash(e?.message || 'Échec export', 'error'); } }}><Download size={15} aria-hidden="true" /><span className="tpa-label">Export CSV</span></button>
              </TopPageActions>
            </div>}
            <div className="ac-panel journal-history" aria-label="Journaux">
            <p role="note">{journalMode === 'supabase' ? 'Journal Supabase · conservation visée : 30 jours. Actualisation toutes les 2 minutes sur la première page visible ; une panne ou une file d’attente peut retarder les événements. Les anciens journaux ne sont pas importés automatiquement.' : translateText('Conservation visée : 30 jours · Archivage non vérifié, purge suspendue.')}</p>
            {journalMode === 'supabase' && journalQueue && journalQueue.pending_at_least > 0 && <p role="status">{journalQueue.pending_at_least}{journalQueue.has_more ? '+' : ''} événement(s) en attente dans la file {journalQueue.backend === 'rivet' ? 'Rivet' : 'sélectionnée'} ; drain Worker {journalQueue.scheduled_drain === 'every-15-minutes' ? 'planifié toutes les 15 minutes.' : 'planifié.'}</p>}
            {journalMode === 'supabase' && journalQueue?.config_valid === false && <p role="alert">Configuration Supabase du journal invalide : de nouveaux événements peuvent ne pas être capturés. Vérifiez les secrets du Worker.</p>}
            {journalMode === 'supabase' && journalQueue?.last_failure && <p role="alert">Dernier échec de transfert : {({ configuration: 'configuration du Worker à vérifier', credentials: 'clé ou droits Supabase refusés', schema: 'fonction du journal introuvable ou point d’accès Supabase incorrect', event_or_schema: 'événement ou schéma refusé', rate_limit: 'limite Supabase atteinte', decrypt: 'déchiffrement impossible : vérifier la clé de la file', service: 'service ou connexion indisponible' } as Record<string, string>)[journalQueue.last_failure.reason] || 'erreur de transfert'} · {journalQueue.last_failure.at}. Les événements restent en attente.</p>}
            {journalMode === 'supabase' && journalQueueError && <p role="alert">État de la file indisponible : les données peuvent être incomplètes.</p>}
            <div className="journal-toolbar">
              <div className="ac-dash-period-pills journal-view-switch" role="group" aria-label="Type de journal">
                <button type="button" className="ac-seg-btn" aria-pressed={journalView === 'all'} onClick={() => { setJournalView('all'); setJournalReset(n => n + 1); setAuditQ(''); setAuditAction(''); if (!auditAction && (auditQ.trim() || auditCursorStack.length > 1)) void loadAuditPage(null, '', true); }}>{translateText('Tous les journaux')}</button>
                <button type="button" className="ac-seg-btn" aria-pressed={journalView === 'audit'} onClick={() => setJournalView('audit')}>Historique détaillé</button>
                <button type="button" className="ac-seg-btn" aria-pressed={journalView === 'api'} onClick={() => setJournalView('api')}>Journal des appels API</button>
              </div>
              <div className="ac-dash-period-pills ac-audit-range-pills" role="group" aria-label="Période">
                {(['24h', '7d', '30d'] as const).map((rKey) => <button key={rKey} type="button" className="ac-seg-btn" aria-pressed={auditRange === rKey} onClick={() => setAuditRange(rKey)}>{rangeShort[rKey]}</button>)}
              </div>
            </div>
            {journalView === 'all' && <nav className="journal-quick-nav" aria-label={translateText('Accès aux journaux')}>
              <span>{translateText('Deux journaux séparés · période sélectionnée')}</span>
              <button type="button" className="secondary" onClick={() => document.getElementById('journal-audit')?.scrollIntoView()}><TriageEye size={14} aria-hidden="true" />{translateText('Voir l’historique')}</button>
              <button type="button" className="secondary" onClick={() => document.getElementById('journal-api')?.scrollIntoView()}><TriageEye size={14} aria-hidden="true" />{translateText('Voir les appels API')}</button>
            </nav>}
            {journalView !== 'api' && <section id="journal-audit" className="ac-panel ac-audit-table-panel" aria-label="Événements du journal">
            <h3>Historique détaillé</h3>
            <div className="ac-metric-grid ac-audit-kpis">
              <article className="ac-metric">
                <div className="as-label">
                  <Activity className="as-icon" size={14} strokeWidth={2} aria-hidden="true" />
                  <span>Actions ({rangeShort[auditRange]})</span>
                </div>
                <div className="as-value">{auditStats?.total ?? '—'}{auditStats && <DeltaChip current={Number(auditStats.total || 0)} previous={auditStats.previous_total} against={rangePrev[auditRange]} />}</div>
                <div className="ac-kpi-sub">
                  {auditStats?.previous_total != null
                    ? `${auditStats.previous_total} sur ${rangePrev[auditRange]}`
                    : rangeLabels[auditRange]}
                </div>
                {days.length >= 2 && (
                  <svg className="ac-audit-spark" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
                    <polyline fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke"
                      points={days.map((d: any, i: number) => `${(i / (days.length - 1)) * 100},${30 - (Number(d.n || 0) / dayMax) * 26}`).join(' ')} />
                  </svg>
                )}
              </article>
              <article className="ac-metric">
                <div className="as-label">
                  <Users className="as-icon" size={14} strokeWidth={2} aria-hidden="true" />
                  <span>Acteurs uniques</span>
                </div>
                <div className="as-value">{auditStats?.unique_actors ?? '—'}{auditStats && <DeltaChip current={Number(auditStats.unique_actors || 0)} previous={auditStats.previous_actors} against={rangePrev[auditRange]} />}</div>
                <div className="ac-kpi-sub">
                  {auditStats?.previous_actors != null
                    ? `${auditStats.previous_actors} sur ${rangePrev[auditRange]}`
                    : 'utilisateurs & système'}
                </div>
              </article>
              <article className="ac-metric">
                <div className="as-label">
                  <ListFilter className="as-icon" size={14} strokeWidth={2} aria-hidden="true" />
                  <span>Sur cette page</span>
                </div>
                <div className="as-value">{auditLog.length}</div>
                <div className="ac-kpi-sub">
                  page {auditCursorStack.length}
                  {auditMeta?.has_more ? ' · suite disponible' : ' · fin'}
                </div>
              </article>
              <article className="ac-metric">
                <div className="as-label">
                  <ShieldCheck className="as-icon" size={14} strokeWidth={2} aria-hidden="true" />
                  <span>Type dominant</span>
                </div>
                <div className="as-value" style={{ fontSize: '1.05rem', wordBreak: 'break-word' }}>
                  {auditAction || topAct?.action || '—'}
                </div>
                <div className="ac-kpi-sub">
                  {auditAction
                    ? 'filtre actif sur ce type'
                    : topAct
                      ? `${topAct.n} événement${Number(topAct.n) > 1 ? 's' : ''}`
                      : 'aucune activité'}
                </div>
              </article>
            </div>

            <div className="ac-audit-charts-grid">
              <section className="ac-panel" aria-label="Actions dans le temps">
                <div className="ac-panel-head">
                  <div>
                    <h3>
                      <BarChart3 className="as-icon" size={16} strokeWidth={2} aria-hidden="true" />
                      <span>Activité dans le temps</span>
                    </h3>
                    <p>{auditRange === '30d' ? translateText('Volume quotidien · 14 derniers jours affichés') : translateText('Volume quotidien d’événements enregistrés')}</p>
                  </div>
                </div>
                {days.length === 0 ? (
                  <div className="atlas-empty" style={{ minHeight: 136 }}>
                    <span className="muted" style={{ fontSize: 13 }}>Pas assez de données sur cette période.</span>
                  </div>
                ) : (
                  <div className="ac-audit-bars">
                    {days.map((d: any) => {
                      const count = Number(d.n || 0);
                      const pct = Math.max(6, Math.round((count / dayMax) * 100));
                      return (
                        <div key={d.day} className="ac-audit-bar-col" title={`${d.day} : ${count} action${count > 1 ? 's' : ''}`}>
                          <span className="ac-audit-bar-val">{count}</span>
                          <div className="ac-audit-bar-track">
                            <div className="ac-audit-bar" style={{ height: `${pct}%` }} />
                          </div>
                          <span className="ac-audit-bar-lbl">{String(d.day || '').slice(5)}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="ac-panel" aria-label="Types d’action">
                <div className="ac-panel-head">
                  <div>
                    <h3>
                      <Layers className="as-icon" size={16} strokeWidth={2} aria-hidden="true" />
                      <span>Types d’action</span>
                    </h3>
                    <p>Cliquez sur une ligne pour filtrer le journal</p>
                  </div>
                </div>
                {topActions.length === 0 ? (
                  <div className="atlas-empty" style={{ minHeight: 136 }}>
                    <span className="muted" style={{ fontSize: 13 }}>Aucune action enregistrée.</span>
                  </div>
                ) : (
                  <div className="ac-audit-hbar-list">
                    {topActions.map((a: any) => {
                      const selected = auditAction === a.action;
                      const pct = Math.max(4, Math.round((Number(a.n || 0) / actMax) * 100));
                      return (
                        <button
                          key={a.action}
                          type="button"
                          className={`ghost ac-audit-hbar-btn${selected ? ' is-selected' : ''}`}
                          onClick={() => setAuditAction(selected ? '' : a.action)}
                          title={selected ? 'Retirer le filtre' : `Filtrer par ${a.action}`}
                        >
                          <span className="ac-audit-hbar-name">{a.action}</span>
                          <span className="ac-audit-hbar-track" aria-hidden="true">
                            <span className="ac-audit-hbar-fill" style={{ width: `${pct}%`, display: 'block' }} />
                          </span>
                          <span className="ac-audit-hbar-n">{a.n}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>

              <div className="ac-panel-head" style={{ marginBottom: 12 }}>
                <div>
                  <h3>
                    <ListFilter className="as-icon" size={16} strokeWidth={2} aria-hidden="true" />
                    <span>Historique détaillé</span>
                  </h3>
                  <p>Recherchez par utilisateur, action, ressource ou adresse IP ; cliquez sur une ligne pour l’inspecter.</p>
                  <p>{journalMode === 'supabase' ? 'Historique Supabase · les anciens journaux ne sont pas importés automatiquement.' : translateText('Historique D1 · les archives R2 ne sont pas encore incluses.')}</p>
                </div>
                <div className="ac-audit-pager ac-audit-pager--top">
                  <span className="ac-audit-pager-meta">
                    {auditMeta
                      ? auditLog.length === 0
                        ? '0 entrée'
                        : `Page ${auditCursorStack.length} · ${auditLog.length} affiché${auditLog.length > 1 ? 's' : ''}${auditMeta.has_more ? ' · suite disponible' : ' · fin'}`
                      : 'Prêt'}
                  </span>
                  <ListPager
                    page={Math.max(0, auditCursorStack.length - 1)}
                    hasMore={Boolean(auditMeta?.has_more && auditMeta?.next_cursor)}
                    disabled={auditLoading}
                    onPageChange={(target) => {
                      const curIdx = auditCursorStack.length - 1;
                      if (target < curIdx) {
                        const stack = auditCursorStack.slice(0, target + 1);
                        setAuditCursorStack(stack);
                        loadAuditPage(stack[stack.length - 1] ?? null, auditQ, false);
                      } else if (target > curIdx) {
                        const next = auditMeta?.next_cursor ?? null;
                        if (!next) return;
                        setAuditCursorStack((prev) => [...prev, next]);
                        loadAuditPage(next, auditQ, false);
                      }
                    }}
                  />
                </div>
              </div>

              {auditError && <p role="alert">{translateText(auditError)}</p>}
              <div className="ac-audit-filters">
                <div className="ac-audit-search-wrap">
                  <Search className="ac-audit-search-ico" size={15} strokeWidth={2} aria-hidden="true" />
                  <input
                    type="search"
                    placeholder="Rechercher (action, détail, utilisateur, IP…)"
                    value={auditQ}
                    onChange={(e) => setAuditQ(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') loadAuditPage(null, auditQ, true);
                    }}
                  />
                  {auditQ ? (
                    <button
                      type="button"
                      className="ghost ac-audit-clear-btn"
                      aria-label="Effacer la recherche"
                      onClick={() => {
                        setAuditQ('');
                        loadAuditPage(null, '', true);
                      }}
                    >
                      <X size={13} strokeWidth={2.2} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>

                <Select
                  value={auditAction}
                  onChange={(e) => setAuditAction(e.target.value)}
                  aria-label="Filtrer par type d’action"
                >
                  <option value="">Tous les types</option>
                  {topActions.map((a: any) => (
                    <option key={a.action} value={a.action}>
                      {a.action} ({a.n})
                    </option>
                  ))}
                </Select>

                <button
                  type="button"
                  className="secondary ac-audit-action-btn"
                  disabled={auditLoading}
                  onClick={() => loadAuditPage(null, auditQ, true)}
                >
                  <Search size={14} strokeWidth={2} aria-hidden="true" />
                  <span>{auditLoading ? '…' : 'Filtrer'}</span>
                </button>

                {hasFilters && (
                  <button
                    type="button"
                    className="secondary ac-audit-action-btn"
                    disabled={auditLoading}
                    onClick={() => {
                      const needManualReload = auditRange === '7d' && !auditAction;
                      setAuditQ('');
                      setAuditAction('');
                      setAuditRange('7d');
                      if (needManualReload) void loadAuditPage(null, '', true);
                    }}
                  >
                    <RotateCcw size={14} strokeWidth={2} aria-hidden="true" />
                    <span>Réinitialiser</span>
                  </button>
                )}
              </div>

              <div className="ac-audit-table-wrap">
                <table className="audit-table">
                  <thead>
                    <tr>
                      <th>{translateText('Horodatage (heure locale)')}</th>
                      <th>Action</th>
                      <th>Ressource</th>
                      <th>Acteur</th>
                      <th>IP</th>
                      <th>Détail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLoading && auditLog.length === 0 && (
                      <>
                        {[0, 1, 2, 3, 4, 5].map((idx) => (
                          <tr key={idx} className="ac-skeleton-inline-row" aria-hidden="true">
                            <td><span className="skeleton ac-skeleton-bar" style={{ width: '78%' }} /></td>
                            <td><span className="skeleton ac-skeleton-bar ac-skeleton-bar--pill" style={{ width: 88 }} /></td>
                            <td><span className="skeleton ac-skeleton-bar" style={{ width: '72%' }} /></td>
                            <td><span className="skeleton ac-skeleton-bar" style={{ width: '64%' }} /></td>
                            <td><span className="skeleton ac-skeleton-bar" style={{ width: '58%' }} /></td>
                            <td><span className="skeleton ac-skeleton-bar" style={{ width: '82%' }} /></td>
                          </tr>
                        ))}
                      </>
                    )}
                    {!auditLoading && !auditError && auditLog.length === 0 && (
                      <tr>
                        <td colSpan={6} className="audit-empty">
                          Aucune entrée pour ces filtres.
                        </td>
                      </tr>
                    )}
                    {auditLog.map((row: any) => {
                      const actor = formatAuditActor(row);
                      const tone = auditPillTone(row.action);
                      const resource = (() => {
                        const ent = String(row.entity || '');
                        let id = row.entity_id != null ? String(row.entity_id) : '';
                        if (id.includes('/')) id = id.split('/').pop() || id;
                        if (id.length > 36) id = id.slice(0, 18) + '…';
                        return [ent, id ? `#${id}` : ''].filter(Boolean).join(' ') || '—';
                      })();
                      return (
                        <tr key={row.id || `${row.created_at}-${row.action}`} className="ac-audit-row">
                          <td className="ac-audit-time">
                            {row.created_at
                              ? new Date(
                                  row.created_at.includes('T') ? row.created_at : row.created_at.replace(' ', 'T') + 'Z',
                                ).toLocaleString('fr-MA', {
                                  day: '2-digit',
                                  month: 'short',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  second: '2-digit',
                                })
                              : '—'}
                          </td>
                          <td>
                            <span className={`ac-audit-pill ac-audit-pill--${tone}`}>
                              {row.action || '—'}
                            </span>
                          </td>
                          <td className="ac-audit-resource">{resource}</td>
                          <td>
                            <div className="audit-actor">
                              <strong>{actor.title}</strong>
                              <span>{actor.sub}</span>
                            </div>
                          </td>
                          <td className="audit-ip"><AuditIpCell ip={row.ip} geo={row.geo} compact /></td>
                          <td className="audit-detail">
                            <RowActionsMenu label="Plus d’actions pour cet événement" actions={[
                              { key: 'details', label: 'Voir détails', icon: <TriageEye size={14} />, onSelect: () => setAuditDetailRow(row) },
                            ]} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

            </section>}
            {journalView !== 'audit' && <Suspense fallback={panelLoading}><ApiLogPanel key={`${journalView}:${journalReset}`} range={auditRange} dockActions={journalView === 'api'} supabase={journalMode === 'supabase'} /></Suspense>}
            </div>
          </div>
        );
      })()}


      {/* v0.7.7 — onglet dédié : TOUT ce qui concerne l'Atlas Agent au même endroit */}
      {activeTab === 'agent' && (
        <div>
          <div className="ac-panel"><Suspense fallback={panelLoading}><AgentDataExport /></Suspense></div>
          <Suspense fallback={<SettingsPanelFallback title="Mémoire & savoir de l’Atlas Agent" description="Chargement des souvenirs, garde-fous et documents de référence…" />}><AgentKnowledgePanel /></Suspense>
          <AgentSecurityPanel
            isOwner={(typeof getRole === 'function' ? getRole() : '') === 'owner'}
            role={typeof getRole === 'function' ? String(getRole() || '') : ''}
          />
          <div className="ac-panel" data-settings-anchor="agent-permissions">
            <div className="ac-settings-panel-head">
              <div>
                <h3>Permissions Atlas Agent</h3>
                <span className="ac-settings-panel-sub">
                  Outils et actions que l’agent peut exécuter en votre nom.
                </span>
              </div>
            </div>
            {/* v0.7.7 — carte résumé + popup façon « Appareils connectés » */}
            <AgentPermissionsPanel asTrigger />
          </div>
          {adminSettings && <Suspense fallback={panelLoading}><AgentModelSettings /></Suspense>}
        </div>
      )}

      {activeTab === 'integrations' && (canAccessAdminSettings() || isOwner) && (
        <div>
          <div className="ac-panel">
            <div className="ac-settings-panel-head">
              <div>
                <h2>Clés API publiques &amp; alertes</h2>
                <span className="ac-settings-panel-sub">
                  Connectez une caisse, un site e-commerce ou un script externe avec un jeton Bearer.
                </span>
              </div>
            </div>
            <IntegrationsPanel />
            <AlertsPanel />
          </div>
          <GithubReportsPanel />
        </div>
      )}

      
{activeTab === 'database' && adminSettings && (
        <div className="ac-panel bk-panel" data-settings-anchor="backup">
          <div className="ac-settings-panel-head">
            <div>
              <h2>Sauvegarde &amp; restauration</h2>
              <span className="ac-settings-panel-sub">
                Sauvegardes compressées et chiffrées (.abk). La planification dépend du service externe configuré.
              </span>
            </div>
          </div>
          {/* v0.9.3 — status strip built from the R2 listing already loaded
              (no extra request, no D1 read). */}
          <BackupStatusStrip list={backupList} status={backupListStatus} truncated={backupListTruncated} total={backupListTotal} checkedAt={backupCheckedAt} cronJob={backupCronJob} cronStatus={backupStatusStatus} />
          <BackupDiagnosticsPanel
            cronJob={backupCronJob}
            cronStatus={backupStatusStatus}
            history={backupHistory}
            historyStatus={backupHistoryStatus}
            historyTruncated={backupHistoryTruncated}
            r2Items={backupList}
            r2Status={backupListStatus}
            r2Truncated={backupListTruncated}
            r2Total={backupListTotal}
            onRefresh={() => { void loadBackupList(true); }}
          />
          <div className="bk-grid">
          <section className="bk-card" aria-labelledby="bk-now-title">
            <div className="bk-card-head">
              <span className="bk-ico" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></svg>
              </span>
              <div>
                <h3 id="bk-now-title">Sauvegarde manuelle</h3>
                <p>Crée tout de suite un snapshot chiffré sur R2, en plus de la planification automatique.</p>
              </div>
            </div>
          <div className="bk-actions">
            <button type="button" className="bk-main-btn" disabled={restoreBusy || backupBusy} onClick={async () => {
              setBackupBusy(true);
              try {
                const r = await api.backupNow();
                toast(r.message || 'Sauvegarde OK', 'success');
                await loadBackupList(true);
              } catch (e: any) {
                toast(e?.message || 'Échec sauvegarde', 'error');
              } finally {
                setBackupBusy(false);
              }
            }}><TriageCalendarDays size={14} aria-hidden="true" />Sauvegarder maintenant</button>
            <button type="button" className="secondary" disabled={restoreBusy || backupBusy} onClick={async () => {
              try {
                const r = await api.backupStatus();
                const d = r.data || {};
                toast(d.has_latest
                  ? `Dernière: ${d.uploaded || 'oui'}${d.size ? ' · ' + Math.round(Number(d.size) / 1024) + ' Ko' : ''}`
                  : 'Aucune sauvegarde.', 'success');
                await loadBackupList(true);
              } catch (e: any) {
                toast(e?.message || 'Statut indisponible', 'error');
              }
            }}><FollowActivity size={14} aria-hidden="true" />Statut</button>
            <button type="button" className="secondary" disabled={restoreBusy || backupBusy} title="Actualiser la liste déroulante" onClick={async () => {
              await loadBackupList(false);
            }}><TriageRefreshCw size={14} aria-hidden="true" />↻ Actualiser</button>
          </div>
          </section>

          <section className="bk-card" aria-labelledby="bk-restore-title">
            <div className="bk-card-head">
              <span className="bk-ico bk-ico--restore" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /><path d="M12 8v4l3 2" /></svg>
              </span>
              <div>
                <h3 id="bk-restore-title">Restaurer depuis R2</h3>
                <p>Session admin suffisante (jeton serveur côté Worker). Une copie de sécurité chiffrée est créée avant chaque restauration.</p>
              </div>
            </div>
          <p>Les nouvelles sauvegardes peuvent contenir les employés, le pointage, la paie et les caisses, mais leur restauration automatique n’est pas encore prise en charge. Les anciennes sauvegardes peuvent ne pas contenir ces données. Les sauvegardes ne sont pas une copie complète de la base.</p>
          <BackupRestoreScope checked={restoreBusinessOnly} disabled={restoreBusy || backupBusy} onChange={setRestoreBusinessOnly} />
          <label className="bk-label" htmlFor="bk-restore-select">Point de restauration</label>
          <div className="bk-restore-row">
            <Select
              id="bk-restore-select"
              value={selectedBackupKey}
              disabled={backupListStatus !== 'ready' || !backupList.length || restoreBusy || backupBusy}
              onChange={(e) => setSelectedBackupKey(e.target.value)}
            >
              {!backupList.length && <option value="">{backupListStatus === 'loading' ? 'Chargement…' : backupListStatus === 'error' ? 'Liste indisponible' : 'Aucune sauvegarde disponible'}</option>}
              {backupList.map((b) => {
                const fmtBackupLabel = () => {
                  if (b.key === 'backups/latest.abk') {
                    if (b.uploaded) {
                      try {
                        const d = new Date(b.uploaded);
                        return `Dernière — ${d.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}`;
                      } catch { /* */ }
                    }
                    return 'Dernière sauvegarde';
                  }
                  // Prefer uploaded timestamp; fallback to stamp in filename atlas-YYYY-MM-DDTHH-MM-SS…
                  let dateSrc = b.uploaded || '';
                  if (!dateSrc) {
                    const m = String(b.key).match(/atlas-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})/);
                    if (m) dateSrc = m[1].replace(/T(\d{2})-(\d{2})-(\d{2})/, 'T$1:$2:$3') + 'Z';
                  }
                  if (dateSrc) {
                    try {
                      const d = new Date(dateSrc);
                      if (!Number.isNaN(d.getTime())) {
                        return d.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
                      }
                    } catch { /* */ }
                  }
                  return b.key.split('/').pop() || b.key;
                };
                return (
                  <option key={b.key} value={b.key}>
                    {fmtBackupLabel()}
                  </option>
                );
              })}
            </Select>
            <button
              type="button"
              className="secondary"
              disabled={restoreBusy || backupBusy || backupListStatus !== 'ready' || !selectedBackupKey}
              onClick={async () => {
                const ok = await confirm({
                  title: 'Restaurer la sauvegarde',
                  message: `${restoreScopeExplanation(restoreBusinessOnly)} Une copie de sécurité chiffrée sera créée d’abord. L’opération peut prendre plusieurs minutes. Continuer ?`,
                  confirmLabel: 'Restaurer',
                });
                if (!ok) return;
                setRestoreBusy(true);
                setOpStartedAt(Date.now());
                setRestoreMsg('Démarrage…');
                setRestoreJob({ status: 'running', progress: 5, message: 'Démarrage de la restauration…' });
                startAtlasLoading();
                setAtlasLoading(5);
                let pollTimer: any = null;
                let stopped = false;
                let polling = false;
                const poll = async (jid?: string) => {
                  if (stopped || polling) return;
                  polling = true;
                  try {
                    const st = await api.backupRestoreStatus(jid);
                    const job = st?.data;
                    if (job) {
                      if (job.status === 'running' || job.status === 'pending') reportBackupDiagnostic('restore', job.error);
                      setRestoreJob(job);
                      setRestoreMsg(job.status === 'failed' ? describeRestoreFailure(job) : (job.message || ''));
                      const prog = Number(job.progress);
                      if (Number.isFinite(prog)) setAtlasLoading(prog);
                      if (job.status === 'ok' || job.status === 'failed') {
                        stopped = true;
                        if (pollTimer) clearInterval(pollTimer);
                        setRestoreBusy(false);
                        localStorage.removeItem('atlas_restore_job_id');
                        doneAtlasLoading();
                        setRestoreMsg(job.status === 'failed' ? describeRestoreFailure(job) : (job.message || ''));
                        if (job.status === 'ok') toast(job.message || 'Restauration terminée', 'success');
                        else { reportBackupDiagnostic('restore', job.error); toast(describeRestoreFailure(job), 'error'); }
                        return;
                      }
                    }
                  } catch { /* keep polling */ } finally { polling = false; }
                };
                try {
                  const body = { key: selectedBackupKey, ...restoreScopeOption(restoreBusinessOnly) };
                  const r = await api.backupRestore(body);
                  const jid = r?.data?.job_id;
                  if (jid) {
                    localStorage.setItem('atlas_restore_job_id', jid);
                    setRestoreJob((prev: any) => ({
                      ...prev,
                      id: jid,
                      status: 'running',
                      message: r.message || prev?.message || 'Restauration en cours…',
                      progress: Math.max(5, Number(prev?.progress) || 5),
                    }));
                    pollTimer = setInterval(() => { void poll(jid); }, 2500);
                    void poll(jid);
                  } else {
                    stopped = true;
                    if (pollTimer) clearInterval(pollTimer);
                    setRestoreBusy(false);
                    doneAtlasLoading();
                    toast(r?.message || 'Pas de job_id — vérifiez les droits', 'error');
                  }
                } catch (e: any) {
                  stopped = true;
                  if (pollTimer) clearInterval(pollTimer);
                  setRestoreBusy(false);
                  localStorage.removeItem('atlas_restore_job_id');
                  doneAtlasLoading();
                  toast(e?.message || 'Échec restauration — l’app reste utilisable, réessayez', 'error');
                }
              }}
            >
              Restaurer
            </button>
          </div>
          </section>
          </div>

          <label className="bk-drop">
            <span className="bk-ico bk-ico--file" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><path d="M12 18v-6" /><path d="m9 15 3-3 3 3" /></svg>
            </span>
            <span className="bk-drop-text">
              <strong>Importer un fichier</strong>
              <span>.abk chiffré ou ancien JSON Atlas. Le jeton n’est demandé que si le fichier vient d’un autre serveur.</span>
            </span>
          <input
            type="file"
            accept=".abk,application/json,.json,application/octet-stream" title="JSON Atlas uniquement"
            disabled={restoreBusy || backupBusy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
                            const ok = await confirm({
                title: 'Importer une sauvegarde',
                message: `Restaurer depuis « ${file.name} » ? ${restoreScopeExplanation(restoreBusinessOnly)} Une sauvegarde de sécurité chiffrée sera créée d’abord.`,
                confirmLabel: 'Restaurer',
              });
              if (!ok) return;
              let fileToken = '';
              try {
                const entered = window.prompt(
                  'Jeton de sauvegarde (optionnel — uniquement si le fichier vient d’un autre serveur). Laissez vide sinon.',
                  '',
                );
                if (entered === null) return; // cancel
                fileToken = String(entered || '').trim();
              } catch { /* */ }
              setRestoreJob({ status: 'running', progress: 0, message: 'Lecture du fichier…' });
              setOpStartedAt(Date.now());
              setRestoreBusy(true);
              setRestoreMsg('Lecture du fichier…');
              try {
                const name = file.name.toLowerCase();
                if (!name.endsWith('.abk') && !name.endsWith('.json')) {
                  throw new Error('Seuls les fichiers .abk (chiffré) ou JSON Atlas sont acceptés');
                }
                let body: any;
                if (name.endsWith('.abk') || file.type === 'application/octet-stream') {
                  const buf = await file.arrayBuffer();
                  const u8 = new Uint8Array(buf);
                  // Binary ABK1 or compressed ABK2 envelope
                  const isAbk = isSupportedAbk(u8);
                  if (!isAbk && !name.endsWith('.json')) {
                    throw new Error('Fichier .abk invalide (format ABK1 ou ABK2 attendu)');
                  }
                  // send as base64 for worker decrypt
                  let binary = '';
                  for (let i = 0; i < u8.length; i++) binary += String.fromCharCode(u8[i]);
                  body = { abk_base64: btoa(binary) };
                } else {
                  const text = await file.text();
                  let parsed: any;
                  try { parsed = JSON.parse(text); } catch { throw new Error('JSON invalide'); }
                  const isEnc = parsed?.fmt === 'atlas-backup-enc-v1';
                  const isPlain = parsed?.tables && (parsed.app === 'atlas-commerce' || parsed.version === 2 || parsed.version === 1 || parsed.exported_at);
                  if (!isEnc && !isPlain) throw new Error('Fichier non compatible — sauvegarde Atlas uniquement');
                  body = { payload: parsed };
                }
                Object.assign(body, restoreScopeOption(restoreBusinessOnly));
                setRestoreJob({ status: 'running', progress: 5, message: 'Démarrage de la restauration…' });
                startAtlasLoading();
                setAtlasLoading(5);
                let pollTimer: any = null;
                let stopped = false;
                let polling = false;
                const poll = async (jid?: string) => {
                  if (stopped || polling) return;
                  polling = true;
                  try {
                    const st = await api.backupRestoreStatus(jid);
                    const job = st?.data;
                    if (job) {
                      if (job.status === 'running' || job.status === 'pending') reportBackupDiagnostic('restore', job.error);
                      setRestoreJob(job);
                      setRestoreMsg(job.status === 'failed' ? describeRestoreFailure(job) : (job.message || ''));
                      const prog = Number(job.progress);
                      if (Number.isFinite(prog)) setAtlasLoading(prog);
                      if (job.status === 'ok' || job.status === 'failed') {
                        stopped = true;
                        if (pollTimer) clearInterval(pollTimer);
                        setRestoreBusy(false);
                        localStorage.removeItem('atlas_restore_job_id');
                        doneAtlasLoading();
                        if (job.status === 'ok') toast(job.message || 'Restauration terminée', 'success');
                        else { reportBackupDiagnostic('restore', job.error); toast(describeRestoreFailure(job), 'error'); }
                      }
                    }
                  } catch { /* */ } finally { polling = false; }
                };
                const r = await api.backupRestore(body, fileToken || undefined);
                const jid = r?.data?.job_id;
                if (jid) {
                  localStorage.setItem('atlas_restore_job_id', jid);
                  setRestoreJob((prev: any) => ({ ...prev, id: jid }));
                  pollTimer = setInterval(() => { void poll(jid); }, 2500);
                  void poll(jid);
                } else {
                  stopped = true;
                  if (pollTimer) clearInterval(pollTimer);
                  setRestoreBusy(false);
                  doneAtlasLoading();
                  toast(r?.message || 'Pas de job_id', 'error');
                }
              } catch (err: any) {
                setRestoreBusy(false);
                localStorage.removeItem('atlas_restore_job_id');
                        doneAtlasLoading();
                toast(err?.message || 'Import échoué — réessayez sans casser l’app', 'error');
              }
            }}
          />
          </label>

          {restoreMsg && (
            <p className="bk-msg" role="status">{restoreMsg}</p>
          )}
        </div>

      )}

      {/* Progress overlay — backup or restore */}
      {adminSettings && (restoreBusy || backupBusy) && typeof document !== 'undefined' && createPortal(
          <div
            className="atlas-restore-overlay"
            role="dialog"
            aria-modal="true"
            style={{
              position: 'fixed', inset: 0, zIndex: 99999,
              background: 'rgba(15,23,42,0.55)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              padding: 24,
              overflow: 'hidden',
              overscrollBehavior: 'none',
              touchAction: 'none',
            }}
            onWheel={(e) => e.preventDefault()}
            onTouchMove={(e) => e.preventDefault()}
          >
            <div className="card atlas-restore-dialog" style={{ maxWidth: 440, width: '100%', padding: 24, textAlign: 'center', maxHeight: 'min(90vh, 520px)', overflow: 'hidden', position: 'relative' }}>
              <h3 style={{ marginTop: 0 }}>
                {backupBusy ? 'Sauvegarde en cours' : 'Restauration en cours'}
              </h3>
              <p style={{ fontSize: 14, color: 'var(--muted)', lineHeight: 1.45, minHeight: 40 }}>
                {backupBusy
                  ? 'Création de la sauvegarde en cours. La progression exacte n’est pas disponible.'
                  : (restoreJob?.message || 'Ne fermez pas l’onglet. Un rafraîchissement réaffichera cette fenêtre jusqu’à la fin.')}
              </p>
              {!backupBusy && (
                <p style={{ fontSize: 12, color: '#71717a', margin: '0 0 4px', lineHeight: 1.4, minHeight: 18 }}>
                  {restoreJob?.table ? <>Table : <strong>{String(restoreJob.table)}</strong></> : null}
                  {restoreJob?.index != null && restoreJob?.total != null ? <> · {restoreJob.index}/{restoreJob.total}</> : null}
                  {restoreJob?.rows != null ? <> · {Number(restoreJob.rows).toLocaleString('fr-FR')} lignes</> : null}
                  {!restoreJob?.table && !restoreJob?.rows && restoreJob?.message?.includes('sécurité') ? 'Point de sécurité…' : null}
                </p>
              )}
              {!backupBusy && (() => {
                const elapsed = restoreElapsedSeconds(restoreJob?.started_at, opStartedAt, restoreClock);
                return <p style={{ fontSize: 13, color: 'var(--muted)', margin: '16px 0 8px' }}>
                  {elapsed === null ? 'Durée indisponible' : `Temps écoulé : ${elapsed} s`}
                </p>;
              })()}
              <p style={{ fontSize: 12, color: 'var(--muted)', margin: '14px 0 0' }}>
                {backupBusy
                  ? 'Création du fichier .abk chiffré sur R2.'
                  : 'La restauration peut modifier les données. Suivez son statut avant de réessayer.'}
              </p>
              {!backupBusy && <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 12 }}>Une restauration en cours ne peut pas être annulée ici. Vérifiez son statut avant toute nouvelle tentative.</p>}
            </div>
          </div>
        , document.body)}

      {activeTab === 'admin' && (canAccessAdminSettings() || isOwner) && (
        <div className="ac-settings-admin">
      <div className="ac-panel">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ minWidth: 0, flex: '1 1 260px' }}>
            <strong style={{ fontSize: 15 }}>Page d’ouverture</strong>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.8, lineHeight: 1.55 }}>
              Où arriver après la connexion — et en ouvrant « / » — sur cet appareil.
              Réglage local : chaque personne choisit la sienne.
            </p>
          </div>
          <Select
            value={startPagePref}
            onChange={(e) => {
              setStartPagePref(e.target.value);
              setStartPage(e.target.value);
              setStartPageSaved(true);
            }}
            style={{ minWidth: 220 }}
            aria-label="Page d'ouverture après connexion"
          >
            {START_PAGES.map((sp) => (
              <option key={sp.value} value={sp.value}>{sp.label}</option>
            ))}
          </Select>
        </div>
        {startPageSaved && (
          <p className="muted" style={{ margin: '8px 0 0', fontSize: 12 }}>
            Enregistré sur cet appareil — appliqué dès la prochaine connexion.
          </p>
        )}
      </div>
        <div className="ac-panel">
          <div className="ac-settings-panel-head">
            <div>
              <h2>Guide d’accueil</h2>
              <span className="ac-settings-panel-sub">
                Revoir l’assistant interactif de démarrage pour ce navigateur.
              </span>
            </div>
          </div>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              resetWelcome();
              window.location.assign('/welcome');
            }}
          >
            Revoir le guide d’accueil
          </button>
        </div>
          <div className="ac-panel">
            <div className="ac-settings-panel-head">
              <div>
                <h2>Administrateur principal</h2>
                <span className="ac-settings-panel-sub">
                  Compte propriétaire : <strong>{ownerInfo?.username || adminConfig?.owner_username || 'admin'}</strong> (secret Cloudflare <code>ADMIN_PASSWORD</code>)
                </span>
              </div>
            </div>
            {adminConfig?.password_secret_format && (
              <div className="ac-settings-subbox">
                <strong>Format du secret mot de passe</strong>
                <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                  {(adminConfig.password_secret_format.rules || []).map((r: string, i: number) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
                <p style={{ marginTop: 8 }}>Exemple : <code>{adminConfig.password_secret_format.example}</code></p>
                <p style={{ marginTop: 6, color: 'var(--muted)' }}>
                  Optionnel : secret <code>ADMIN_USERNAME</code> (défaut <code>admin</code>).
                </p>
              </div>
            )}
          </div>

          <div className="card" style={{ marginBottom: 16 }}>
            <h2 style={{ fontSize: 16, marginBottom: 12 }}>Comptes de l&apos;équipe</h2>
            <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 12 }}>
              Ajoutez des collaborateurs. Ils se connectent avec leur identifiant et leur mot de passe.
              Les suppressions (facture, produit, etc.) demandent une simple confirmation — la session et le code OTP protègent déjà le compte.
              Seul le compte propriétaire voit cet onglet.
            </p>
            {isDemoToken(getToken()) ? (
              <p role="note" data-visual-review="demo-user-create-disabled">La création d’utilisateurs est indisponible en mode démo.</p>
            ) : (
              <button type="button" data-visual-review="user-create" onClick={() => setUserCreateOpen(true)}>+ Ajouter un utilisateur</button>
            )}
            {userCreateOpen && !pwOpen && <SettingsUserDialog onClose={closeUserCreate}><form autoComplete="off" onSubmit={e => { e.preventDefault(); createUser(); }}>
              <h2 id="create-team-user-title">Créer un utilisateur</h2>
            <div className="grid grid-2" style={{ marginBottom: 12 }}>
              <div className="form-row">
                <label>Identifiant</label>
                <input name="team-new-identifier" autoComplete="off" value={newUser.username} onChange={(e) => setNewUser({ ...newUser, username: e.target.value })} placeholder="ex: secretaire" />
              </div>
              <div className="form-row" data-settings-anchor="display_name">
                <label>Nom affiché</label>
                <input name="team-new-display" autoComplete="off" value={newUser.display_name} onChange={(e) => setNewUser({ ...newUser, display_name: e.target.value })} placeholder="ex: Fatima — secrétariat" />
              </div>
              <div className="form-row">
                <label>Mot de passe</label>
                <input name="team-new-secret" autoComplete="new-password" type="password" value={newUser.password} onChange={(e) => setNewUser({ ...newUser, password: e.target.value })} />
              </div>
              <div className="form-row">
                <label>E-mail (OTP) — optionnel</label>
                <input name="team-new-email" autoComplete="off" type="email" value={newUser.email} onChange={(e) => setNewUser({ ...newUser, email: e.target.value })} placeholder="vide = OTP sur l'e-mail principal" />
              </div>
              <div className="form-row">
                <label>Rôle</label>
                <Select value={newUser.role} onChange={(e) => setNewUser({ ...newUser, role: e.target.value })}>
                  <option value="stock">{translate('Magasinier (scan, stock, proposer produit · pas de caisse)', uiLang)}</option>
                  <option value="secretaire">{translate('Secrétaire (tout le métier · pas admin serveur)', uiLang)}</option>
                  <option value="admin">{translate('Admin (stock & ventes)', uiLang)}</option>
                  <option value="user">{translate('Lecture limitée', uiLang)}</option>
                </Select>
              </div>
            </div>
            {newUserError && <p role="alert">{newUserError}</p>}
            <div className="modal-actions"><button type="button" className="secondary" onClick={closeUserCreate}><SweepX size={14} aria-hidden="true" />Annuler</button><button type="submit"><TriagePlus size={14} aria-hidden="true" />Créer l&apos;utilisateur</button></div>
            </form></SettingsUserDialog>}

            {editingUser && !pwOpen && (
              <SettingsUserDialog titleId="edit-team-user-title" onClose={() => setEditingUser(null)}>
                <h3 id="edit-team-user-title" style={{ fontSize: 15, marginBottom: 10 }}>Modifier « <bdi data-user-data>{editingUser.username}</bdi> »</h3>
                <div className="grid grid-2" style={{ marginBottom: 12 }}>
                  <div className="form-row" data-settings-anchor="display_name">
                    <label>Nom affiché</label>
                    <input value={editingUser.display_name || ''} onChange={(e) => setEditingUser({ ...editingUser, display_name: e.target.value })} />
                  </div>
                  <div className="form-row">
                    <label>Rôle</label>
                    <Select value={editingUser.role || 'secretaire'} onChange={(e) => setEditingUser({ ...editingUser, role: e.target.value })}>
                      <option value="stock">{translate('Magasinier (scan, stock, proposer produit · pas de caisse)', uiLang)}</option>
                      <option value="secretaire">{translate('Secrétaire (tout le métier · pas admin serveur)', uiLang)}</option>
                      <option value="admin">{translate('Admin (stock & ventes)', uiLang)}</option>
                      <option value="user">{translate('Lecture limitée', uiLang)}</option>
                    </Select>
                  </div>
                  <div className="form-row">
                    <label>Nouveau mot de passe (optionnel)</label>
                    <input autoComplete="new-password" name="team-edit-new-secret" type="password" value={editingUser.password || ''} onChange={(e) => setEditingUser({ ...editingUser, password: e.target.value })} placeholder="Laisser vide = inchangé" />
                  </div>
                  <div className="form-row">
                    <label>E-mail (OTP) — optionnel</label>
                    <input type="email" value={editingUser.email || ''} onChange={(e) => setEditingUser({ ...editingUser, email: e.target.value })} placeholder="vide = OTP sur l'e-mail principal" />
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" onClick={() => {
                    setPwTitle(`Modifier « ${editingUser.username} »`);
                    setPendingAction(() => async (password: string) => {
                      await api.updateAdminUser(editingUser.id, {
                        confirm_password: password,
                        display_name: editingUser.display_name,
                        role: editingUser.role,
                        email: editingUser.email || '',
                        password: editingUser.password || undefined,
                      });
                      flash('Utilisateur mis à jour.');
                      setEditingUser(null);
                      setPwOpen(false); setPendingAction(null);
                      await reloadAdmin();
                    });
                    setPwOpen(true);
                  }}><SweepSave size={14} aria-hidden="true" />Enregistrer</button>
                  <button type="button" className="secondary" onClick={() => setEditingUser(null)}><SweepX size={14} aria-hidden="true" />Annuler</button>
                </div>
              </SettingsUserDialog>
            )}

            <table className="data-table ac-team-users-table" style={{ marginTop: 20, width: '100%' }}>
              <thead>
                <tr>
                  <th>Identifiant</th>
                  <th>Nom affiché</th>
                  <th>Rôle</th>
                  <th>E-mail (OTP)</th>
                  <th>Créé le</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {adminUsers.length === 0 && (
                  <tr><td colSpan={6} style={{ color: 'var(--muted)' }}>Aucun utilisateur secondaire</td></tr>
                )}
                {adminUsers.map((u) => (
                  <tr key={u.id}>
                    <td>{u.username}</td>
                    <td>{u.display_name || '—'}</td>
                    <td>{roleLabel(u.role)}</td>
                    <td style={{ fontSize: 12 }}>{u.email || <span title="OTP envoyé sur l'e-mail principal">— principal</span>}</td>
                    <td style={{ fontSize: 12 }}>{u.created_at}</td>
                    <td className="row-actions-cell">
                      <button type="button" className="secondary" title="Modifier" aria-label={`Modifier ${u.username}`} data-tooltip="Modifier"
                        onClick={() => setEditingUser({ ...u, password: '' })}>
                        <Pencil size={14} aria-hidden="true" />
                      </button>
                      <TimedUndoDelete iconOnly width="34px" deleteLabel="Supprimer" undoLabel="Annuler" initialSeconds={10} onConfirm={() => deleteUser(u.id, u.username)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card" style={{ marginBottom: 16 }}>
            <h2 style={{ fontSize: 16, marginBottom: 8 }}>Équipe &amp; rôles</h2>
            <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 12 }}>
              Aperçu des permissions par rôle. Les autorisations sont contrôlées par le serveur et peuvent dépendre de l’action et de la configuration. Le propriétaire dispose des droits administrateur.
            </p>
            <div className="settings-role-summary" aria-label="Présentation des rôles">
              <div><strong>Utilisateur</strong><span>Consultation selon les droits de son compte.</span></div>
              <div><strong>Magasinier</strong><span>Stock, scan et demandes liées aux produits.</span></div>
              <div><strong>Secrétaire</strong><span>Opérations commerciales et suivi quotidien.</span></div>
              <div><strong>Admin</strong><span>Gestion et configuration administratives.</span></div>
            </div>
            <div className="table-wrap">
              <table className="data-table ac-role-matrix" aria-label="Aperçu des permissions par rôle" style={{ width: '100%', fontSize: 13 }}>
                <thead>
                  <tr>
                    <th>Action</th>
                    <th>Utilisateur</th>
                    <th>Magasinier</th>
                    <th>Secrétaire</th>
                    <th>Admin</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ['Consulter stock / produits / scan', 'Oui', 'Oui', 'Oui', 'Oui'],
                    ['Proposer nouveau produit (→ PC)', '—', 'Oui', 'Oui', 'Oui'],
                    ['Ajuster stock (demande → PC)', '—', 'Oui', 'Oui', 'Oui'],
                    ['Consulter factures / rapports argent', 'Oui', '—', 'Oui', 'Oui'],
                    ['Créer / modifier ventes, achats, clients', '—', '—', 'Oui', 'Oui'],
                    ['Vente rapide / encaissement', '—', '—', 'Oui', 'Oui'],
                    ['Annuler (void) une facture', '—', '—', 'Oui', 'Oui'],
                    ['Supprimer produits / bulk', '—', '—', 'Oui', 'Oui'],
                    ['Paramètres entreprise / PDF', '—', '—', '—', 'Oui'],
                    ['Gérer utilisateurs & audit', '—', '—', '—', 'Oui'],
                    ['Clôture de période fiscale', '—', '—', '—', 'Oui'],
                    ['Clés API & webhooks', '—', '—', '—', 'Oui'],
                    ['Export archive / secrets', '—', '—', '—', 'Oui'],
                  ].map((row) => (
                    <tr key={row[0]}>
                      <td>{row[0]}</td>
                      {row.slice(1).map((value, index) => <td key={index} style={{ textAlign: 'center' }}><span className={`settings-role-access ${value === 'Oui' ? 'is-allowed' : 'is-unavailable'}`} aria-label={value === 'Oui' ? 'Autorisé' : 'Non indiqué'}>{value === 'Oui' ? '✓ Oui' : '—'}</span></td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card" style={{ marginBottom: 16 }}>
            <h2 style={{ fontSize: 16, marginBottom: 8 }}>Journal d&apos;audit</h2>
            <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 12 }}>
              Historique des actions sensibles — section dédiée.
            </p>
            <button type="button" className="secondary" onClick={() => setActiveTab('audit')}>
              Ouvrir le journal d&apos;audit
            </button>
          </div>

          <div className="card" style={{ marginBottom: 16 }}>
            <h2 style={{ fontSize: 16, marginBottom: 8 }}>Pack mensuel (sauvegarde comptable)</h2>
            <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 12 }}>
              Export propriétaire : factures, paiements, mouvements de stock et dépenses du mois (JSON ou CSV multi-sections).
            </p>
            <div className="settings-month-pack-actions">
              <div className="form-row" style={{ margin: 0 }}>
                <MonthPicker aria-label="Mois du pack mensuel" id="atlas-month-pack" value={monthPack} onChange={(v) => setMonthPack(v || new Date().toISOString().slice(0, 7))} />
              </div>
              <button
                type="button"
                onClick={async () => {
                  const month = monthPack;
                  try {
                    setMonthPackError('');
                    await api.exportMonthPack(month, 'json');
                    flash(`Pack ${month} (JSON) téléchargé.`);
                  } catch (e: any) {
                    const msg = String(e?.message || 'Échec export');
                    setMonthPackError(msg);
                    setSettingsFormError('');
                    setSaveMsg('');
                  }
                }}
              ><FollowDownload size={14} aria-hidden="true" />
                JSON
              </button>
              <button
                type="button"
                className="secondary"
                onClick={async () => {
                  const month = monthPack;
                  try {
                    setMonthPackError('');
                    await api.exportMonthPack(month, 'csv');
                    flash(`Pack ${month} (CSV) téléchargé.`);
                  } catch (e: any) {
                    const msg = String(e?.message || 'Échec export');
                    setMonthPackError(msg);
                    setSettingsFormError('');
                    setSaveMsg('');
                  }
                }}
              ><SweepFileSpreadsheet size={14} aria-hidden="true" />
                CSV
              </button>
            </div>
            {monthPackError ? (
              <p className="field-error" role="alert" style={{ marginTop: 12 }}>
                {monthPackError}
              </p>
            ) : null}
          </div>

          <div className="card" style={{ marginBottom: 16 }}>
            <h2 style={{ fontSize: 16, marginBottom: 8 }}>Intégrité &amp; régression E2E</h2>
            <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 12 }}>
              Contrôle stock négatif / numéros doublons, puis scénario éphémère sell → pay → WR (nettoyage auto).
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              <button
                type="button"
                className="secondary"
                onClick={async () => {
                  try {
                    const r: any = await api.getIntegrityStatus();
                    const d = r.data || {};
                    flash(
                      d.ok
                        ? `OK — stock négatif: ${d.negative_stock_products}, doublons n°: ${d.duplicate_invoice_numbers}`
                        : `Attention — stock négatif: ${d.negative_stock_products}, doublons n°: ${d.duplicate_invoice_numbers}`,
                      d.ok ? 'success' : 'error',
                    );
                  } catch (e: any) {
                    flash(e?.message || 'Échec', 'error');
                  }
                }}
              ><FollowActivity size={14} aria-hidden="true" />
                Statut intégrité
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const r: any = await api.runIntegrityRegression();
                    const steps = r.data?.steps || r.steps || [];
                    const failed = steps.filter((prev: any) => !prev.ok);
                    if (failed.length) {
                      flash(`Régression: ${failed.length} échec(s) — ${failed.map((f: any) => f.name).join(', ')}`, 'error');
                    } else {
                      flash(r.message || `Régression OK (${steps.length} étapes)`);
                    }
                  } catch (e: any) {
                    flash(e?.message || 'Échec régression', 'error');
                  }
                }}
              ><FollowPlay size={14} aria-hidden="true" />
                Lancer régression E2E
              </button>
            </div>
          </div>

          <div className="ac-panel ac-settings-danger-card settings-danger-zone" data-settings-anchor="danger">
            <div className="ac-settings-panel-head">
              <div>
                <h2 className="ac-settings-danger-title">Zone sensible</h2>
                <span className="ac-settings-panel-sub">
                  Actions réservées au propriétaire. Chaque action demande une confirmation explicite.
                </span>
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  try {
                    const payload = {
                      exported_at: new Date().toISOString(),
                      version: 'company_settings',
                      data: settings || {},
                    };
                    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
                    const a = document.createElement('a');
                    a.href = URL.createObjectURL(blob);
                    a.download = `atlas-settings-${new Date().toISOString().slice(0, 10)}.json`;
                    a.click();
                    URL.revokeObjectURL(a.href);
                    toast('Export des paramètres téléchargé', 'success');
                  } catch (e: any) {
                    toast(e?.message || 'Échec export', 'error');
                  }
                }}
              ><TriageDownload size={14} aria-hidden="true" />
                Exporter les paramètres (JSON)
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setActiveTab('audit');
                  try { setSearchParams({ tab: 'audit' }, { replace: true, state: location.state }); } catch { /* */ }
                }}
              ><TriageEye size={14} aria-hidden="true" />
                Voir le journal d’audit
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setPwTitle('Confirmer une action sensible');
                  setPendingAction(async () => {
                    setPwOpen(false);
                    setPendingAction(null);
                    toast(
                      'Aucune suppression automatique de données ici. Utilisez une restauration .abk pour revenir en arrière, ou contactez le support.',
                      'success',
                    );
                  });
                  setPwOpen(true);
                }}
              ><FollowLock size={14} aria-hidden="true" />
                Action protégée (mot de passe)
              </button>
            </div>
            <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 12, marginBottom: 0 }}>
              Astuce : pour une vraie remise à zéro métier, restaurez une sauvegarde antérieure plutôt que d’effacer la base à la main.
            </p>
          </div>

          <div className="card">
            <h2 style={{ fontSize: 16, marginBottom: 8 }}>Serveur</h2>
            <p style={{ fontSize: 13 }}>Environnement : <strong>{adminConfig?.environment || '—'}</strong></p>
            <p style={{ fontSize: 13 }}>OTP vers : <strong>{adminConfig?.otp_to || '—'}</strong></p>
            <p style={{ fontSize: 13 }}>OTP de : <strong>{adminConfig?.otp_from || '—'}</strong></p>
            <p style={{ fontSize: 13 }}>
              Secret ADMIN_PASSWORD :{' '}
              <strong style={{ color: adminConfig?.password_configured ? 'var(--ok, green)' : 'var(--bad, red)' }}>
                {adminConfig?.password_configured ? 'configuré' : 'manquant'}
              </strong>
            </p>
          </div>
        </div>
      )}


      </div>{/* settings-main */}
      </div>{/* settings-shell */}

      {auditDetailRow && createPortal(
          <div
            className="audit-detail-modal-backdrop"
            role="presentation"
            onClick={() => setAuditDetailRow(null)}
          >
            <div
              className="audit-detail-modal audit-detail-modal--expanded card"
              role="dialog"
              aria-modal="true"
              aria-labelledby="audit-detail-title"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="audit-detail-heading">
                <h3 id="audit-detail-title">Détail de l’entrée</h3>
                <button type="button" className="secondary" aria-label="Fermer" onClick={() => setAuditDetailRow(null)}>×</button>
              </div>
              <dl className="audit-detail-dl">
                <div>
                  <dt>{translateText('Heure enregistrée (UTC)')}</dt>
                  <dd><bdi dir="ltr" translate="no">{auditDetailRow.created_at || '—'}</bdi></dd>
                </div>
                <div>
                  <dt>Action</dt>
                  <dd>
                    <code dir="ltr" translate="no">{auditDetailRow.action || '—'}</code>
                  </dd>
                </div>
                <div>
                  <dt>Ressource</dt>
                  <dd>
                    <bdi dir="auto" translate="no">{[auditDetailRow.entity, auditDetailRow.entity_id].filter(Boolean).join(' · ') || '—'}</bdi>
                  </dd>
                </div>
                <div>
                  <dt>Acteur</dt>
                  <dd>
                    <bdi dir="auto" translate="no">{formatAuditActor(auditDetailRow).title}</bdi>
                    {' — '}
                    {formatAuditActor(auditDetailRow).sub}
                  </dd>
                </div>
                <div>
                  <dt>IP</dt>
                  <dd><AuditIpCell ip={auditDetailRow.ip} geo={auditDetailRow.geo} /></dd>
                </div>
                <div>
                  <dt>Détail enregistré</dt>
                  <dd className="audit-detail-full" translate="no" dir="auto">{auditDetailRow.detail || '—'}</dd>
                </div>
              </dl>
              {Number(auditDetailRow.id) > 0 && <AuditAgentExplanation key={auditDetailRow.id} id={Number(auditDetailRow.id)} />}
              <h4>Détails de la connexion</h4>
              <AuditRequestDetails row={auditDetailRow} kind="audit" />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
                <button type="button" className="secondary" onClick={() => setAuditDetailRow(null)}>
                  Fermer
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* v0.9.3 — popup flottant dès qu’un réglage change (porté sur <body> :
          un ancêtre transformé cassait position: fixed et l’envoyait sous la page). */}
      {canSaveSection && (settingsDirty || justSaved || blockedNotice) && createPortal(
        <div
          className={`settings-sticky-save ac-settings-float${justSaved && !settingsDirty ? ' is-saved' : ''}${blockedNotice ? ' is-blocked' : ''}`}
          data-unsaved-allow
          role="region"
          aria-label="Enregistrement des paramètres"
          aria-live="polite"
        >
          <span className="ac-settings-float-dot" aria-hidden />
          <span className="ac-settings-float-text">
            <b>{justSaved && !settingsDirty ? 'Paramètres enregistrés' : blockedNotice ? 'Enregistrez ou annulez avant de quitter' : 'Modifications non enregistrées'}</b>
            <i>{TAB_TITLES[activeTab] || 'Paramètres'}</i>
          </span>
          {settingsDirty ? (
            <div className="settings-sticky-save-actions">
              <button type="button" className="secondary settings-sticky-discard" disabled={saving} onClick={discardSettings}>
                Annuler
              </button>
              <SaveToggle
                size="sm"
                idleText="Enregistrer"
                savedText="Enregistré"
                busy={saving}
                success={saveOk}
                dirty={settingsDirty}
                disabled={saving}
                onClick={() => void save()}
              />
            </div>
          ) : null}
        </div>,
        document.querySelector('[data-settings-surface]') || document.body,
      )}

      <LanguageSoonDialog open={langOpen} onClose={() => setLangOpen(false)} />

      <PasswordConfirm
        open={pwOpen}
        title={pwTitle}
        description="Cette action est immédiate. Confirmez pour continuer."
        confirmLabel="Confirmer"
        onCancel={() => { setPwOpen(false); setPendingAction(null); }}
        onConfirm={async (password) => {
          if (pendingAction) await pendingAction(password);
        }}
      />

      <div className="ac-settings-subbox" style={{ marginTop: 14 }}>
        <strong>Sécurité :</strong> Le mot de passe administrateur est géré de façon sécurisée côté serveur et n&apos;est jamais stocké dans la base de données ni affiché dans cette interface.
      </div>
      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          name={lightbox.name}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
}


function PeriodLockPanel() {
  const [period, setPeriod] = useState('');
  const [msg, setMsg] = useState('');
  const canEditPeriod = canAccessCompanySettings();
  useEffect(() => {
    api.getPeriodLock().then((r: any) => setPeriod(r.data?.fiscal_locked_through || '')).catch(() => {});
  }, []);
  const save = async (clear = false) => {
    try {
      const r: any = await api.setPeriodLock(clear ? { clear: true } : { fiscal_locked_through: period });
      setMsg(r.message || 'OK');
      if (clear) setPeriod('');
    } catch (e: any) {
      setMsg(e?.message || 'Erreur');
    }
  };
  return (
    <div>
      <div className="form-row" data-settings-anchor="period_lock" style={{ maxWidth: 200 }}>
        <label>Clôturé jusqu&apos;à (YYYY-MM)</label>
        <input value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="2026-06" disabled={!canEditPeriod} />
      </div>
      {canEditPeriod ? (
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" onClick={() => save(false)}><TriageSave size={14} aria-hidden="true" />Enregistrer la clôture</button>
          <button type="button" className="secondary" onClick={() => save(true)}><FollowUnlock size={14} aria-hidden="true" />Rouvrir</button>
        </div>
      ) : (
        <p style={{ fontSize: 13, color: 'var(--muted)' }}>Lecture seule — contactez le propriétaire.</p>
      )}
      {msg && <p style={{ fontSize: 13, marginTop: 8 }}>{msg}</p>}
    </div>
  );
}

/* v0.7 — Aperçu PDF : le rendu réel du document (données + QR) s'affiche DANS
   l'app, dans un cadre façon papier ; pour le Reçu on demande d'abord si le
   QR « situation client » doit apparaître sur cet aperçu. */
const DOC_PREVIEW_LABELS: Record<string, string> = {
  invoice: 'Facture',
  quote: 'Devis',
  receipt: 'Reçu',
  bill: 'Achat',
  credit: 'Avoir',
  report: 'Rapport',
  employee: 'Fiche employé',
  delivery: 'BL',
};

function DocPreviewPanel() {
  const [preview, setPreview] = useState<{ type: string; url: string } | null>(null);
  const [askReceipt, setAskReceipt] = useState(false);
  const openPreview = (type: string, qrSit?: '0' | '1') => {
    const url =
      `${BASE}/api/settings/invoice-preview?type=${type}` +
      `&token=${encodeURIComponent(getToken() || '')}` +
      (qrSit ? `&qr_situation=${qrSit}` : '');
    setPreview({ type, url });
  };
  return (
    <>
      <div className="card">
        <h2 style={{ fontSize: 16, marginTop: 0, marginBottom: 8 }} data-settings-anchor="doc-preview">Aperçu PDF</h2>
        <p className="muted" style={{ fontSize: 13, marginTop: 0, marginBottom: 12 }}>
          Aperçus des modèles avec des données fictives et les paramètres de votre société. Les QR sont des exemples non vérifiables. Ces documents ne sont pas des pièces à envoyer au client.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {Object.keys(DOC_PREVIEW_LABELS).map((docType) => (
            <button
              key={docType}
              type="button"
              className="secondary doc-preview-link"
              onClick={() => (docType === 'receipt' ? setAskReceipt(true) : openPreview(docType))}
            >
              {DOC_PREVIEW_LABELS[docType]}
            </button>
          ))}
        </div>
      </div>

      {askReceipt && createPortal(
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="QR situation client" onClick={() => setAskReceipt(false)}>
          <div className="modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <h3>QR « situation client » sur cet aperçu ?</h3>
            <p style={{ fontSize: 13.5, lineHeight: 1.5, color: 'var(--muted)' }}>
              Le QR de vérification est fictif. Voulez-vous ajouter un exemple de QR « situation client » sur cet aperçu ?
            </p>
            <div className="modal-actions" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="secondary" onClick={() => { setAskReceipt(false); openPreview('receipt', '0'); }}><FollowQrCode size={14} aria-hidden="true" />
                Sans QR situation
              </button>
              <button type="button" className="primary" onClick={() => { setAskReceipt(false); openPreview('receipt', '1'); }}><FollowQrCode size={14} aria-hidden="true" />
                Avec QR situation
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {preview && createPortal(
        <div className="modal-overlay doc-preview-overlay" role="dialog" aria-modal="true" aria-label={`Aperçu ${DOC_PREVIEW_LABELS[preview.type] || 'document'}`} onClick={() => setPreview(null)}>
          <div className="doc-preview-modal" onClick={(e) => e.stopPropagation()}>
            <header className="doc-preview-head">
              <strong>Aperçu — {DOC_PREVIEW_LABELS[preview.type] || 'Document'}</strong>
              <span className="doc-preview-actions">
                <a className="secondary" href={preview.url} target="_blank" rel="noreferrer">Ouvrir dans un onglet</a>
                <button type="button" className="secondary" onClick={() => setPreview(null)}>Fermer</button>
              </span>
            </header>
            <iframe title={`Aperçu ${DOC_PREVIEW_LABELS[preview.type] || 'document'}`} src={preview.url} className="doc-preview-frame" />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
