import { Plus as TriagePlus, X as TriageX } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Smartphone, ScanLine, ArrowRight } from 'lucide-react';
import { api } from '../api';
import ImageLightbox from '../components/ui/ImageLightbox';

type ProductRequest = { id: number; code: string; name?: string; sku?: string; unit?: string; quantity?: number; category?: string; photo_url?: string; created_by?: string; created_at?: string };

/** Scanning is a phone task; desktop retains the existing request workflow. */
export default function DesktopScanHandoff() {
  const navigate = useNavigate();
  const [requests, setRequests] = useState<ProductRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lightbox, setLightbox] = useState<{ src: string; name: string } | null>(null);
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { const result = await api.listProductRequests('open'); setRequests(result.data || []); }
    catch { setError('Impossible de charger les demandes. Réessayez.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const dismiss = async (id: number) => {
    try { await api.closeProductRequest(id, { status: 'dismissed' }); setRequests(rows => rows.filter(row => row.id !== id)); }
    catch { setError('Impossible de rejeter la demande. Réessayez.'); }
  };
  return <div className="desktop-scan-handoff atlas-page">
    <section className="desktop-scan-hero">
      <span className="desktop-scan-icon" aria-hidden="true"><Smartphone size={30} /><ScanLine size={18} /></span>
      <p className="desktop-scan-eyebrow">SCAN MOBILE</p>
      <h1>Scannez depuis votre téléphone</h1>
      <p>Le scanner est disponible dans l’application mobile ou sur le site ouvert depuis votre téléphone. Connectez-vous au même compte, puis ouvrez Scan.</p>
      <div className="desktop-scan-actions"><Link to="/android" className="btn">Découvrir l’application <ArrowRight size={16} aria-hidden="true" /></Link><Link to="/products" className="btn secondary">Voir les produits</Link></div>
    </section>
    <section className="desktop-scan-requests" aria-labelledby="desktop-requests-title">
      <header><div><h2 id="desktop-requests-title">Demandes de création</h2><p>Retrouvez ici les demandes envoyées depuis le scan mobile.</p></div><button type="button" className="secondary" onClick={() => void load()} disabled={loading}>Actualiser</button></header>
      {error && <p role="alert">{error}</p>}
      {loading ? <p role="status">Chargement des demandes…</p> : requests.length === 0 && !error ? <p>Aucune demande en attente.</p> : null}
      <ul className="scan-requests-list">{requests.map(r => <li key={r.id} className="scan-requests-row">
        {r.photo_url ? <button type="button" className="scan-requests-photo-btn" aria-label={`Agrandir la photo de ${r.name || r.code}`} onClick={() => setLightbox({ src: r.photo_url!, name: r.name || r.code })}><img className="scan-requests-photo" src={r.photo_url} alt="" loading="lazy" /></button> : <span className="scan-requests-photo scan-requests-photo--none" aria-hidden="true" />}
        <div className="scan-requests-info"><strong>{r.code}</strong>{r.name && <span>{r.name}</span>}<em>{r.created_by || '—'}{r.created_at ? ` · ${String(r.created_at).replace('T', ' ').slice(0, 16)}` : ''}</em></div>
        <div className="scan-requests-actions"><button type="button" onClick={() => navigate('/products', { state: { newWithBarcode: r.code, newWithName: r.name || '', newWithSku: r.sku || r.code, newWithUnit: r.unit || 'unité', newWithQuantity: Number(r.quantity || 0), newWithCategory: r.category || '' } })}><TriagePlus size={14} aria-hidden="true" />Créer produit</button><button type="button" className="secondary" onClick={() => void dismiss(r.id)}><TriageX size={14} aria-hidden="true" />Rejeter</button></div>
      </li>)}</ul>
    </section>
    {lightbox && <ImageLightbox src={lightbox.src} name={lightbox.name} onClose={() => setLightbox(null)} />}
  </div>;
}
