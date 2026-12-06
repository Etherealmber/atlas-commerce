import { useEffect, useMemo, useRef, useState } from 'react';
import { getToken } from '../auth';
import './bank-statement-preview.css';
import { parseStatementCsv, statementCandidates, type LedgerCandidate, type StatementRow } from '../lib/bankStatementPreview';

type LedgerEntry = { id?: unknown; payment_method?: unknown; entry_type?: unknown; amount?: unknown; expense_date?: unknown; description?: unknown };

/** Local-only preview; does not create or persist accounting matches. */
export default function BankStatementPreview({ expenses, currency }: { expenses: LedgerEntry[]; currency: string }) {
  const [rows, setRows] = useState<StatementRow[]>([]);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const token = useRef(getToken());
  const clear = () => { generation.current++; setRows([]); setError(''); if (fileRef.current) fileRef.current.value = ''; };
  useEffect(() => {
    const onProfile = () => { if (getToken() !== token.current) { token.current = getToken(); clear(); } };
    window.addEventListener('atlas-profile-changed', onProfile);
    window.addEventListener('storage', onProfile);
    window.addEventListener('focus', onProfile);
    return () => { generation.current++; window.removeEventListener('atlas-profile-changed', onProfile); window.removeEventListener('storage', onProfile); window.removeEventListener('focus', onProfile); };
  }, []);
  const entries = useMemo<LedgerCandidate[]>(() => expenses.flatMap(entry => {
    const method = String(entry.payment_method || '').toLowerCase();
    if (method !== 'bank' && method !== 'virement') return [];
    const amount = Number(entry.amount), id = Number(entry.id), date = String(entry.expense_date || '').slice(0, 10);
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isSafeInteger(id) || id <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
    const sign = entry.entry_type === 'income' || entry.entry_type === 'owner_contrib' ? 1 : -1;
    const cents = sign * Math.round(amount * 100);
    if (!Number.isSafeInteger(cents)) return [];
    return [{ id, date, description: String(entry.description || ''), cents }];
  }), [expenses]);
  const readFile = async (file?: File) => {
    clear();
    if (!file) return;
    if (file.size > 1_000_000) { setError('Fichier trop volumineux (1 Mo maximum).'); return; }
    const current = generation.current, session = getToken();
    try {
      const text = await file.text();
      const parsed = parseStatementCsv(text);
      if (generation.current === current && session === getToken()) setRows(parsed);
    } catch (e) {
      if (generation.current === current && session === getToken()) setError(e instanceof Error ? e.message : 'Lecture impossible.');
    }
  };
  return (
    <section className="ac-panel bank-statement-preview" aria-labelledby="bank-preview-title">
      <h2 id="bank-preview-title">Relevé bancaire : aperçu local</h2>
      <p>Comparez un relevé aux écritures bancaires chargées, dans la devise {currency}. Les suggestions ne sont pas des rapprochements confirmés : aucune écriture n’est modifiée ou enregistrée. Le fichier reste dans cet onglet.</p>
      <p>CSV UTF-8 séparé par des points-virgules : <code>date;description;montant</code> (débit négatif) ou <code>date;description;débit;crédit</code> (montants positifs). Date AAAA-MM-JJ ou JJ/MM/AAAA. Maximum 500 lignes.</p>
      <label htmlFor="bank-preview-file">Choisir un relevé CSV</label>{' '}
      <input id="bank-preview-file" ref={fileRef} type="file" accept=".csv,text/csv" onChange={event => void readFile(event.currentTarget.files?.[0])} />{' '}
      <button type="button" className="secondary" onClick={clear}>Effacer l’aperçu</button>
      {error && <p role="alert">{error}</p>}
      {rows.length > 0 && <div role="region" aria-label="Suggestions du relevé bancaire" tabIndex={0} style={{ overflowX: 'auto', marginTop: 12 }}>
        <p role="status">{rows.length} opération(s). Vérifiez les dates, les montants et les doublons ; les écritures non chargées ne sont pas comparées.</p>
        <table><thead><tr><th>Date</th><th>Description</th><th>Montant</th><th>Écritures candidates</th></tr></thead><tbody>
          {rows.map((row, index) => {
            const candidates = statementCandidates(row, entries);
            return <tr key={index}><td>{row.date}</td><td>{row.description}</td><td>{(row.cents / 100).toFixed(2)} {currency}</td><td>{candidates.length ? candidates.map(candidate => `#${candidate.id} ${candidate.description}`).join(' · ') : 'Aucune candidate chargée'}</td></tr>;
          })}
        </tbody></table>
      </div>}
    </section>
  );
}
