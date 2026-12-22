import { Check as FollowCheck } from 'lucide-react';
import { Check as SweepCheck, X as SweepX } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getToken } from '../auth';
import { api, getBase } from '../api';
import './bank-statement-preview.css';
import { parseStatementCsv, statementCandidates, statementDigest, type LedgerCandidate, type StatementRow } from '../lib/bankStatementPreview';

type LedgerEntry = { id?: unknown; payment_method?: unknown; entry_type?: unknown; amount?: unknown; expense_date?: unknown; description?: unknown };
type SavedMatch = { id: number; row_index: number; expense_id: number; stale: number };
type Selection = { index: number; expenseId: number; operationId: string };

export default function BankStatementPreview({ expenses, currency }: { expenses: LedgerEntry[]; currency: string }) {
  const [rows, setRows] = useState<StatementRow[]>([]);
  const [hash, setHash] = useState('');
  const [matches, setMatches] = useState<SavedMatch[] | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const inFlight = useRef<number | null>(null);
  const identity = useRef({ token: getToken(), base: getBase() });
  const clear = () => { generation.current++; setRows([]); setHash(''); setMatches(null); setSelection(null); setError(''); setBusy(false); if (fileRef.current) fileRef.current.value = ''; };
  useEffect(() => {
    const onProfile = () => {
      if (getToken() !== identity.current.token || getBase() !== identity.current.base) {
        identity.current = { token: getToken(), base: getBase() }; clear();
      }
    };
    window.addEventListener('atlas-profile-changed', onProfile);
    window.addEventListener('storage', onProfile);
    window.addEventListener('focus', onProfile);
    return () => { generation.current++; window.removeEventListener('atlas-profile-changed', onProfile); window.removeEventListener('storage', onProfile); window.removeEventListener('focus', onProfile); };
  }, []);
  const entries = useMemo<LedgerCandidate[]>(() => expenses.flatMap(entry => {
    const method = String(entry.payment_method || '').trim().toLowerCase();
    const type = String(entry.entry_type || 'expense');
    if (!['bank', 'virement', 'transfer'].includes(method) || !['income', 'owner_contrib', 'expense', 'owner_draw'].includes(type)) return [];
    const amount = Number(entry.amount), id = Number(entry.id), date = String(entry.expense_date || '').slice(0, 10);
    if (!Number.isFinite(amount) || amount <= 0 || amount !== Math.round(amount * 100) / 100 || !Number.isSafeInteger(id) || id <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
    const sign = type === 'income' || type === 'owner_contrib' ? 1 : -1;
    const cents = sign * Math.round(amount * 100);
    if (!Number.isSafeInteger(cents)) return [];
    return [{ id, date, description: String(entry.description || ''), cents }];
  }), [expenses]);
  const readFile = async (file?: File) => {
    clear();
    if (!file) return;
    if (file.size > 1_000_000) { setError('Fichier trop volumineux (1 Mo maximum).'); return; }
    const current = generation.current, session = getToken(), base = getBase();
    try {
      const text = await file.text();
      const parsed = parseStatementCsv(text);
      const digest = await statementDigest(text);
      if (generation.current === current && session === getToken() && base === getBase()) { setRows(parsed); setHash(digest); }
    } catch (e) {
      if (generation.current === current && session === getToken() && base === getBase()) setError(e instanceof Error ? e.message : 'Lecture impossible.');
    }
  };
  const run = async (action: () => Promise<void>) => {
    if (inFlight.current === generation.current || !hash) return;
    const current = generation.current, session = getToken(), base = getBase();
    inFlight.current = current; setBusy(true); setError('');
    const active = () => generation.current === current && session === getToken() && base === getBase();
    try { await action(); } catch (e) { if (active()) setError(`${e instanceof Error ? e.message : 'Opération impossible.'} Vérifiez avant de réessayer.`); }
    finally { if (inFlight.current === current) inFlight.current = null; if (active()) setBusy(false); }
  };
  const refreshMatches = async () => {
    const current = generation.current, session = getToken(), base = getBase();
    const result = await api.getBankStatementMatches(hash);
    if (generation.current === current && session === getToken() && base === getBase()) setMatches(result.data);
  };
  const confirm = () => void run(async () => {
    if (!selection) return;
    const current = generation.current, session = getToken(), base = getBase();
    const row = rows[selection.index];
    await api.saveBankStatementMatch({ statement_hash: hash, row_index: selection.index, expense_id: selection.expenseId, date: row.date, cents: row.cents, currency, operation_id: selection.operationId });
    if (generation.current !== current || session !== getToken() || base !== getBase()) return;
    await refreshMatches();
    if (generation.current === current && session === getToken() && base === getBase()) setSelection(null);
  });
  const remove = (id: number) => void run(async () => {
    const current = generation.current, session = getToken(), base = getBase();
    await api.deleteBankStatementMatch(id);
    if (generation.current === current && session === getToken() && base === getBase()) await refreshMatches();
  });
  return (
    <section className="ac-panel bank-statement-preview" aria-labelledby="bank-preview-title">
      <h2 id="bank-preview-title">Relevé bancaire</h2>
      <p>Comparez le relevé aux écritures chargées réglées par banque ou virement (cartes et chèques exclus), dans la devise {currency}. Le fichier reste dans cet onglet. Vous pouvez enregistrer manuellement des associations : aucune écriture n’est modifiée.</p>
      <p>CSV UTF-8 séparé par des points-virgules : <code>date;description;montant</code> (débit négatif) ou <code>date;description;débit;crédit</code> (montants positifs). Date AAAA-MM-JJ ou JJ/MM/AAAA. Maximum 500 lignes.</p>
      <label htmlFor="bank-preview-file">Choisir un relevé CSV</label>{' '}
      <input id="bank-preview-file" ref={fileRef} type="file" accept=".csv,text/csv" disabled={busy} onChange={event => void readFile(event.currentTarget.files?.[0])} />{' '}
      <button type="button" className="secondary" disabled={busy} onClick={clear}>Effacer l’aperçu</button>
      {error && <p role="alert">{error}</p>}
      {rows.length > 0 && <div role="region" aria-label="Suggestions du relevé bancaire" tabIndex={0} style={{ overflowX: 'auto', marginTop: 12 }}>
        <p role="status">{rows.length} opération(s). Vérifiez les dates, montants et doublons ; seules les écritures chargées sont proposées. Un fichier modifié est traité comme un autre relevé.</p>
        <p>Pour retrouver les associations, rechargez exactement le même fichier. Les descriptions du relevé ne sont pas envoyées au serveur.</p>
        <button type="button" className="secondary" disabled={busy} onClick={() => void run(refreshMatches)}>{matches ? 'Actualiser les associations' : 'Charger les associations enregistrées'}</button>
        <table><thead><tr><th>Date</th><th>Description</th><th>Montant</th><th>Écritures candidates</th></tr></thead><tbody>
          {rows.map((row, index) => {
            const candidates = statementCandidates(row, entries), saved = matches?.find(m => m.row_index === index);
            return <tr key={index}><td>{row.date}</td><td>{row.description}</td><td>{(row.cents / 100).toFixed(2)} {currency}</td><td>
              {saved ? <><span>{saved.stale ? 'Association à vérifier (écriture modifiée ou supprimée)' : 'Associé'} : #{saved.expense_id}</span>{' '}<button type="button" className="secondary" disabled={busy} onClick={() => remove(saved.id)}>Retirer l’association</button></> : candidates.length ? candidates.map(candidate => <div key={candidate.id}>
                <span>#{candidate.id} {candidate.description}</span>{' '}
                {matches && <button type="button" className="secondary" disabled={busy || !!selection} onClick={() => setSelection({ index, expenseId: candidate.id, operationId: crypto.randomUUID() })}><FollowCheck size={14} aria-hidden="true" />Choisir #{candidate.id}</button>}
              </div>) : 'Aucune candidate chargée'}
              {selection?.index === index && <div><p>Confirmer l’association avec l’écriture #{selection.expenseId} ?</p><button type="button" disabled={busy} onClick={confirm}><SweepCheck size={14} aria-hidden="true" />Confirmer</button>{' '}<button type="button" className="secondary" disabled={busy} onClick={() => setSelection(null)}><SweepX size={14} aria-hidden="true" />Annuler</button></div>}
            </td></tr>;
          })}
        </tbody></table>
      </div>}
    </section>
  );
}
