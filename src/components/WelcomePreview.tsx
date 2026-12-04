import { useEffect, useMemo, useRef, useState } from 'react';
import { AtlasLockup } from './brand/AtlasLockup';
import { DefaultAvatar } from './ui/DefaultAvatar';
import { BarChart3, Boxes, Search, ShoppingBag, Wallet, Bell, ChevronRight, FileText, ArrowLeft, History, Settings, Moon, Sun, X, Check } from 'lucide-react';
import './welcome-interactive-preview.css';

const products = [
  { name: 'Marbre blanc', sku: 'MAR-001', stock: 24, price: '480,00 DH', color: '#cbd5e1' },
  { name: 'Carrelage sable', sku: 'CAR-012', stock: 4, price: '125,00 DH', color: '#e7d2b6' },
  { name: 'Granit anthracite', sku: 'GRA-008', stock: 16, price: '365,00 DH', color: '#8795a8' },
];
type Page = 'dashboard' | 'products' | 'sales' | 'balance' | 'invoices' | 'settings';
const pages: { id: Page; label: string; Icon: typeof Boxes }[] = [
  { id: 'dashboard', label: 'Tableau de bord', Icon: BarChart3 },
  { id: 'products', label: 'Produits', Icon: Boxes },
  { id: 'sales', label: 'Ventes', Icon: ShoppingBag },
  { id: 'balance', label: 'Solde', Icon: Wallet },
  { id: 'invoices', label: 'Factures', Icon: FileText },
];

function StoneArtwork({ color }: { color: string }) {
  return <svg viewBox="0 0 80 80" width="100%" height="100%" aria-hidden="true"><rect width="80" height="80" fill={color}/><path d="M-5 57C20 39 25 51 45 30S65 15 86 4M-5 64C20 46 28 58 50 35S69 22 86 12M-4 20C15 24 19 9 39 -4" fill="none" stroke="#fff" strokeOpacity=".55" strokeWidth="2"/><path d="M-4 52C20 34 23 47 44 26S65 11 84 0" fill="none" stroke="#59616b" strokeOpacity=".2" strokeWidth="1"/></svg>;
}

/** Self-contained sample interface. No API, routing or real account data. */
export function WelcomePreview({ phone = false }: { phone?: boolean }) {
  const [page, setPage] = useState<Page>('dashboard');
  const [previewTheme, setPreviewTheme] = useState<'light' | 'dark'>(() => typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
  const [popup, setPopup] = useState<'notifications' | 'user' | null>(null);
  const [unread, setUnread] = useState(true);
  const [imageOpen, setImageOpen] = useState(false);
  const [themeTransition, setThemeTransition] = useState(0);
  const changeTheme = (theme: 'light' | 'dark') => { if (theme !== previewTheme) { setPreviewTheme(theme); setThemeTransition(n => n + 1); } };
  const viewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!imageOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setImageOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [imageOpen]);
  const switchPage = (next: Page) => {
    setPage(next); setProduct(null); setInvoice(null); setPopup(null); setImageOpen(false);
    viewRef.current?.scrollTo?.({ top: 0 });
  };
  const [query, setQuery] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [product, setProduct] = useState<(typeof products)[number] | null>(null);
  const [invoiceFilter, setInvoiceFilter] = useState<'all' | 'open'>('all');
  const [invoice, setInvoice] = useState<string | null>(null);
  const pageName = page === 'settings' ? 'Paramètres' : product ? 'Historique du produit' : pages.find(p => p.id === page)?.label || 'Tableau de bord';
  const [balanceFilter, setBalanceFilter] = useState<'all' | 'income' | 'expense'>('all');
  const [period, setPeriod] = useState<'today' | 'week'>('today');
  const visible = useMemo(() => products.filter(p => (!lowOnly || p.stock < 5) && `${p.name} ${p.sku}`.toLowerCase().includes(query.toLowerCase())), [query, lowOnly]);
  return <div className={`wp-demo${phone ? ' wp-demo--phone' : ''}`} data-preview-theme={previewTheme} aria-label="Aperçu interactif fictif d’Atlas Commerce">
    <div className="wp-demo-top"><span className="wp-demo-page-name">{pageName}</span><span className="wp-demo-badge">DONNÉES FICTIVES</span><div className="wp-demo-actions">
      <button type="button" className="wp-icon-button" aria-label={previewTheme === 'light' ? 'Mode sombre de l’aperçu' : 'Mode clair de l’aperçu'} onClick={() => changeTheme(previewTheme === 'light' ? 'dark' : 'light')}>{previewTheme === 'light' ? <Moon size={16} /> : <Sun size={16} />}</button>
      <button type="button" className="wp-icon-button wp-bell" aria-label="Notifications fictives" aria-expanded={popup === 'notifications'} onClick={() => setPopup(popup === 'notifications' ? null : 'notifications')}><Bell size={16} />{unread && <i />}</button>
      <button type="button" className="wp-icon-button wp-avatar" aria-label="Menu utilisateur fictif" aria-expanded={popup === 'user'} onClick={() => setPopup(popup === 'user' ? null : 'user')}><DefaultAvatar /></button>
    </div>
    {popup && <div className="wp-popup" role="dialog" aria-label={popup === 'user' ? 'Menu utilisateur fictif' : 'Notifications fictives'}><div className="wp-popup-head"><strong>{popup === 'user' ? 'Compte exemple' : 'Notifications'}</strong><button type="button" className="wp-icon-button" aria-label="Fermer" onClick={() => setPopup(null)}><X size={14} /></button></div>{popup === 'user' ? <><small>Administrateur · Aperçu fictif</small><button type="button" className="wp-popup-item" onClick={() => switchPage('settings')}><Settings size={15} /> Paramètres</button></> : <><p>{unread ? 'Stock bas · Carrelage sable' : 'Vous êtes à jour.'}</p>{unread && <button type="button" className="wp-popup-item" onClick={() => setUnread(false)}><Check size={15} /> Marquer comme lu</button>}</>}</div>}
    </div>
    <div className="wp-demo-layout">
      <nav className="wp-demo-nav" aria-label="Pages de l’aperçu"><span className="wp-side-brand"><AtlasLockup markOnly height={22} label="" idle /><b>Atlas</b><small>Stock & facturation</small></span><small className="wp-side-label">VUE D’ENSEMBLE</small>{pages.map(({ id, label, Icon }) => <button key={id} type="button" aria-pressed={page === id} onClick={() => switchPage(id)}><Icon size={17} /><span>{label}</span></button>)}</nav>
      <div className="wp-demo-main" ref={viewRef}>
        {page === 'dashboard' && <>
          <div className="wp-demo-heading"><div><small>VUE D’ENSEMBLE</small><h3>Tableau de bord</h3><p>Bienvenue dans votre espace de travail.</p></div><button type="button" className="wp-demo-filter" onClick={() => setPeriod(period === 'today' ? 'week' : 'today')}>{period === 'today' ? 'Aujourd’hui' : 'Cette semaine'} ▾</button></div>
          <div className="wp-demo-metrics"><div><span>Ventes {period === 'today' ? 'du jour' : 'de la semaine'}</span><strong>{period === 'today' ? '12 450' : '58 240'} <small>DH</small></strong><em>↗ Activité</em></div><div><span>Trésorerie</span><strong>84 350 <small>DH</small></strong><em>Caisse & banque</em></div><button type="button" onClick={() => { switchPage('products'); setLowOnly(true); }}><span>Stock bas</span><strong>1 <small>produit</small></strong><em>Voir les alertes →</em></button></div>
          <div className="wp-demo-panels"><div className="wp-demo-chart"><div><strong>Activité des ventes</strong><small>Évolution fictive</small></div><div className="wp-demo-bars">{[32,55,39,75,58,88,68].map((n,i)=><i key={i} style={{height:`${n}%`}} />)}</div><span>Lun　 Mar　 Mer　 Jeu　 Ven　 Sam　 Dim</span></div><div className="wp-demo-activity"><strong>Activité récente</strong><p><i>↗</i> Vente enregistrée <b>2 450 DH</b></p><p><i>□</i> Stock actualisé <b>MAR-001</b></p><p><i>✓</i> Paiement reçu <b>1 200 DH</b></p></div></div>
        </>}
        {page === 'products' && !product && <><div className="wp-demo-heading"><div><small>CATALOGUE</small><h3>Produits</h3><p>Retrouvez et suivez vos articles.</p></div><span className="wp-demo-count">{visible.length} produits</span></div>
          <div className="wp-demo-tools"><label><Search size={16} /><input aria-label="Rechercher un produit fictif" placeholder="Rechercher un produit…" value={query} onChange={e => setQuery(e.target.value)} /></label><button type="button" className="wp-demo-filter" aria-pressed={lowOnly} onClick={() => setLowOnly(!lowOnly)}>Stock bas {lowOnly ? '✓' : ''}</button></div>
          <div className="wp-demo-table"><div className="wp-demo-table-head"><span>Produit</span><span>Stock</span><span>Prix</span></div>{visible.map(p => <button type="button" className="wp-demo-row" key={p.sku} onClick={() => { setProduct(p); viewRef.current?.scrollTo?.({ top: 0 }); }}><span><i><StoneArtwork color={p.color} /></i><span><b>{p.name}</b><small>{p.sku}</small></span></span><span className={p.stock < 5 ? 'wp-low' : ''}>{p.stock} unités</span><span>{p.price} <ChevronRight size={14}/></span></button>)}{!visible.length && <p className="wp-demo-empty">Aucun produit trouvé.</p>}</div>
        </>}
        {page === 'products' && product && <div className="wp-history" role="region" aria-label="Historique du produit">
          <button type="button" className="wp-demo-filter wp-back" onClick={() => setProduct(null)}><ArrowLeft size={15} /> Produits</button>
          <section className="wp-history-card"><div className="wp-history-hero"><button type="button" className="wp-history-image" aria-label="Agrandir l’image du produit" onClick={() => setImageOpen(true)}><StoneArtwork color={product.color} /></button><div><small>FICHE PRODUIT</small><h3>{product.name}</h3><p>{product.sku} · Matériaux</p></div></div><div className="wp-history-chips"><span>Stock <b>{product.stock} unités</b></span><span>{product.price}</span></div><small>Créé par Équipe exemple</small></section>
          <section className="wp-history-card"><h3><History size={17} /> Historique des mouvements <span>2</span></h3><div className="wp-movement"><strong>Entrée de stock</strong><time>24/10/2026 · 10:15</time><p>Qté +10 · {Math.max(0, product.stock - 8)} → {product.stock + 2}</p><small>Réapprovisionnement · Créé par Équipe exemple</small></div><div className="wp-movement"><strong>Vente</strong><time>25/10/2026 · 14:30</time><p>Qté -2 · {product.stock + 2} → {product.stock}</p><small>FA-2026-048 · Créé par Équipe exemple</small></div></section>
        </div>}
        {page === 'balance' && <><div className="wp-demo-heading"><div><small>TRÉSORERIE</small><h3>Solde &amp; mouvements</h3><p>Une vue claire de votre caisse et de votre banque.</p></div><Wallet size={20} /></div><div className="wp-demo-metrics"><div><span>Solde actuel</span><strong>84 350 <small>DH</small></strong><em>Caisse &amp; banque</em></div><div><span>Entrées</span><strong>18 900 <small>DH</small></strong><em>Ventes et recettes</em></div><div><span>Sorties</span><strong>6 450 <small>DH</small></strong><em>Achats et dépenses</em></div></div><div className="wp-history-card wp-ledger"><div className="wp-ledger-head"><strong>Transactions récentes</strong><div className="wp-filter-group" aria-label="Filtrer les transactions">{([{id:'all',label:'Toutes'},{id:'income',label:'Entrées'},{id:'expense',label:'Sorties'}] as const).map(f => <button type="button" key={f.id} className="wp-demo-filter" aria-pressed={balanceFilter === f.id} onClick={() => setBalanceFilter(f.id)}>{f.label}</button>)}</div></div>{balanceFilter !== 'expense' && <p><span>↙ &nbsp; Vente comptoir <small>25 octobre · Caisse</small></span><b className="wp-positive">+ 2 450 DH</b></p>}{balanceFilter !== 'income' && <p><span>↗ &nbsp; Achat fournisseur <small>24 octobre · Banque</small></span><b>− 1 200 DH</b></p>}{balanceFilter !== 'expense' && <p><span>↙ &nbsp; Règlement client <small>23 octobre · Banque</small></span><b className="wp-positive">+ 3 600 DH</b></p>}</div></>}
        {page === 'invoices' && <><div className="wp-demo-heading"><div><small>VENTES</small><h3>Factures de vente</h3><p>Suivez vos factures et leurs règlements.</p></div><FileText size={20} /></div><div className="wp-demo-metrics"><div><span>Total liste</span><strong>3</strong><em>Factures</em></div><div><span>Ouvertes</span><strong>1</strong><em>À régler</em></div><div><span>Payées</span><strong>2</strong><em>Ce mois-ci</em></div></div><div className="wp-history-card wp-ledger"><div className="wp-ledger-head"><strong>Factures récentes</strong><button type="button" className="wp-demo-filter" aria-pressed={invoiceFilter === 'open'} onClick={() => { setInvoice(null); setInvoiceFilter(invoiceFilter === 'all' ? 'open' : 'all'); }}>Factures ouvertes {invoiceFilter === 'open' ? '✓' : ''}</button></div>{[{id:'FA-2026-048',client:'Client exemple',total:'2 450 DH',status:'Ouverte'}, {id:'FA-2026-047',client:'Commerce exemple',total:'3 600 DH',status:'Payée'}, {id:'FA-2026-046',client:'Client comptoir',total:'890 DH',status:'Payée'}].filter(x => invoiceFilter === 'all' || x.status === 'Ouverte').map(x => <button type="button" key={x.id} className="wp-invoice-row" onClick={() => setInvoice(invoice === x.id ? null : x.id)} aria-expanded={invoice === x.id}><span><strong>{x.id}</strong><small>{x.client} · {x.status}</small></span><b>{x.total}</b><ChevronRight size={15} /></button>)}{invoice && <div className="wp-invoice-detail" role="status"><strong>{invoice}</strong><span>Facture fictive · Consultez le montant et le statut dans la liste.</span></div>}</div></>}
        {page === 'settings' && <><div className="wp-demo-heading"><div><small>VOTRE ESPACE</small><h3>Paramètres</h3><p>Personnalisez cet aperçu sans modifier votre compte.</p></div><Settings size={20} /></div><div className="wp-history-card wp-settings"><strong>Apparence</strong><p>Choisissez le thème de cette démonstration uniquement.</p><div className="wp-filter-group" role="group" aria-label="Thème de l’aperçu">{(['light','dark'] as const).map(t => <button type="button" className="wp-demo-filter" key={t} aria-pressed={previewTheme === t} onClick={() => changeTheme(t)}>{t === 'light' ? <Sun size={14} /> : <Moon size={14} />}{t === 'light' ? 'Clair' : 'Sombre'} {previewTheme === t && <Check size={13} />}</button>)}</div></div><div className="wp-history-card wp-settings"><strong>Compte exemple</strong><p>Administrateur · Les réglages sont fictifs et restent dans cet aperçu.</p></div></>}
        {page === 'sales' && <><div className="wp-demo-heading"><div><small>ACTIVITÉ COMMERCIALE</small><h3>Ventes</h3><p>Suivez vos dernières opérations.</p></div><Wallet size={22} /></div><div className="wp-demo-metrics"><div><span>Ventes du jour</span><strong>12 450 <small>DH</small></strong></div><div><span>Factures</span><strong>8</strong></div><div><span>En attente</span><strong>2</strong></div></div><div className="wp-demo-activity wp-demo-sales"><strong>Dernières ventes</strong><p>FA-2026-048 <b>Client exemple · 2 450 DH</b></p><p>VR-2026-031 <b>Vente comptoir · 890 DH</b></p><p>FA-2026-047 <b>Client exemple · 3 600 DH</b></p></div></>}
      </div>
    </div>
    {themeTransition > 0 && <div key={themeTransition} className="wp-theme-reveal" aria-hidden="true" />}
    {imageOpen && product && <div className="wp-image-overlay" role="dialog" aria-label={`Image de ${product.name}`} aria-modal="true"><button type="button" className="wp-icon-button wp-image-close" aria-label="Fermer l’image" autoFocus onClick={() => setImageOpen(false)}><X size={18}/></button><div className="wp-image-large"><StoneArtwork color={product.color} /></div><strong>{product.name}</strong></div>}
    {phone && <nav className="wp-phone-dock" aria-label="Navigation mobile de l’aperçu">{pages.map(({id, label, Icon}) => <button key={id} type="button" aria-label={label} aria-pressed={page === id} onClick={() => switchPage(id)}><Icon size={17}/><span>{id === 'dashboard' ? 'Accueil' : label}</span></button>)}</nav>}
    <div className="wp-demo-caption">Explorez les pages, les filtres et les historiques : aucune donnée réelle n’est modifiée.</div>
  </div>;
}
