import { useMemo, useState } from 'react';
import { BarChart3, Boxes, Search, ShoppingBag, Wallet, Bell, ChevronRight } from 'lucide-react';
import './welcome-interactive-preview.css';

const products = [
  { name: 'Marbre blanc', sku: 'MAR-001', stock: 24, price: '480,00 DH', color: '#cbd5e1' },
  { name: 'Carrelage sable', sku: 'CAR-012', stock: 4, price: '125,00 DH', color: '#e7d2b6' },
  { name: 'Granit anthracite', sku: 'GRA-008', stock: 16, price: '365,00 DH', color: '#8795a8' },
];
type Page = 'dashboard' | 'products' | 'sales';
const pages: { id: Page; label: string; Icon: typeof Boxes }[] = [
  { id: 'dashboard', label: 'Tableau de bord', Icon: BarChart3 },
  { id: 'products', label: 'Produits', Icon: Boxes },
  { id: 'sales', label: 'Ventes', Icon: ShoppingBag },
];

/** Self-contained sample interface. No API, routing or real account data. */
export function WelcomePreview() {
  const [page, setPage] = useState<Page>('dashboard');
  const [query, setQuery] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [product, setProduct] = useState<(typeof products)[number] | null>(null);
  const [period, setPeriod] = useState<'today' | 'week'>('today');
  const visible = useMemo(() => products.filter(p => (!lowOnly || p.stock < 5) && `${p.name} ${p.sku}`.toLowerCase().includes(query.toLowerCase())), [query, lowOnly]);
  return <div className="wp-demo" aria-label="Aperçu interactif fictif d’Atlas Commerce">
    <div className="wp-demo-top"><span className="wp-demo-brand">◈ <b>Atlas Commerce</b></span><span className="wp-demo-badge">DONNÉES FICTIVES</span><Bell size={16} aria-hidden="true" /></div>
    <div className="wp-demo-layout">
      <nav className="wp-demo-nav" aria-label="Pages de l’aperçu">{pages.map(({ id, label, Icon }) => <button key={id} type="button" aria-pressed={page === id} onClick={() => { setPage(id); setProduct(null); }}><Icon size={17} /><span>{label}</span></button>)}</nav>
      <div className="wp-demo-main">
        {page === 'dashboard' && <>
          <div className="wp-demo-heading"><div><small>VUE D’ENSEMBLE</small><h3>Tableau de bord</h3><p>Bienvenue dans votre espace de travail.</p></div><button type="button" className="wp-demo-filter" onClick={() => setPeriod(period === 'today' ? 'week' : 'today')}>{period === 'today' ? 'Aujourd’hui' : 'Cette semaine'} ▾</button></div>
          <div className="wp-demo-metrics"><div><span>Ventes {period === 'today' ? 'du jour' : 'de la semaine'}</span><strong>{period === 'today' ? '12 450' : '58 240'} <small>DH</small></strong><em>↗ Activité</em></div><div><span>Trésorerie</span><strong>84 350 <small>DH</small></strong><em>Caisse & banque</em></div><button type="button" onClick={() => { setPage('products'); setLowOnly(true); }}><span>Stock bas</span><strong>1 <small>produit</small></strong><em>Voir les alertes →</em></button></div>
          <div className="wp-demo-panels"><div className="wp-demo-chart"><div><strong>Activité des ventes</strong><small>Évolution fictive</small></div><div className="wp-demo-bars">{[32,55,39,75,58,88,68].map((n,i)=><i key={i} style={{height:`${n}%`}} />)}</div><span>Lun　 Mar　 Mer　 Jeu　 Ven　 Sam　 Dim</span></div><div className="wp-demo-activity"><strong>Activité récente</strong><p><i>↗</i> Vente enregistrée <b>2 450 DH</b></p><p><i>□</i> Stock actualisé <b>MAR-001</b></p><p><i>✓</i> Paiement reçu <b>1 200 DH</b></p></div></div>
        </>}
        {page === 'products' && <><div className="wp-demo-heading"><div><small>CATALOGUE</small><h3>Produits</h3><p>Retrouvez et suivez vos articles.</p></div><span className="wp-demo-count">{visible.length} produits</span></div>
          <div className="wp-demo-tools"><label><Search size={16} /><input aria-label="Rechercher un produit fictif" placeholder="Rechercher un produit…" value={query} onChange={e => setQuery(e.target.value)} /></label><button type="button" className="wp-demo-filter" aria-pressed={lowOnly} onClick={() => setLowOnly(!lowOnly)}>Stock bas {lowOnly ? '✓' : ''}</button></div>
          <div className="wp-demo-table"><div className="wp-demo-table-head"><span>Produit</span><span>Stock</span><span>Prix</span></div>{visible.map(p => <button type="button" className="wp-demo-row" key={p.sku} onClick={() => setProduct(p)}><span><i style={{background:p.color}} /><span><b>{p.name}</b><small>{p.sku}</small></span></span><span className={p.stock < 5 ? 'wp-low' : ''}>{p.stock} unités</span><span>{p.price} <ChevronRight size={14}/></span></button>)}{!visible.length && <p className="wp-demo-empty">Aucun produit trouvé.</p>}</div>
          {product && <div className="wp-demo-detail" role="status"><button type="button" onClick={() => setProduct(null)} aria-label="Fermer le détail">×</button><b>{product.name}</b><span>{product.sku} · {product.stock} unités · {product.price}</span><small>Fiche fictive — aucune modification réelle</small></div>}
        </>}
        {page === 'sales' && <><div className="wp-demo-heading"><div><small>ACTIVITÉ COMMERCIALE</small><h3>Ventes</h3><p>Suivez vos dernières opérations.</p></div><Wallet size={22} /></div><div className="wp-demo-metrics"><div><span>Ventes du jour</span><strong>12 450 <small>DH</small></strong></div><div><span>Factures</span><strong>8</strong></div><div><span>En attente</span><strong>2</strong></div></div><div className="wp-demo-activity wp-demo-sales"><strong>Dernières ventes</strong><p>FA-2026-048 <b>Client exemple · 2 450 DH</b></p><p>VR-2026-031 <b>Vente comptoir · 890 DH</b></p><p>FA-2026-047 <b>Client exemple · 3 600 DH</b></p></div></>}
      </div>
    </div>
    <div className="wp-demo-caption">Essayez les onglets, la recherche et les filtres : cet aperçu ne touche pas à vos données.</div>
  </div>;
}
