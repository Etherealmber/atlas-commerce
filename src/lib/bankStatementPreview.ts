export type StatementRow = { date: string; description: string; cents: number };
export type LedgerCandidate = { id: number; date: string; description: string; cents: number };

/** Strict semicolon CSV: either a signed amount or separate debit/credit columns. */
export function parseStatementCsv(text: string): StatementRow[] {
  if (text.length > 1_000_000) throw new Error('Fichier trop volumineux (1 Mo maximum).');
  text = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else field += c;
    } else if (c === '"' && field === '' && !closed) quoted = true;
    else if (c === ';') { row.push(field); field = ''; closed = false; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = ''; closed = false;
      if (row.some(v => v.trim())) rows.push(row);
      row = [];
      if (rows.length > 501) throw new Error('Maximum 500 opérations par fichier.');
    } else {
      if (closed || c === '"') throw new Error('CSV mal formé.');
      field += c;
    }
  }
  if (quoted) throw new Error('CSV mal formé.');
  row.push(field);
  if (row.some(v => v.trim())) rows.push(row);
  if (rows.length > 501) throw new Error('Maximum 500 opérations par fichier.');
  const header = rows.shift()?.map(v => v.replace(/^\uFEFF/, '').trim().toLowerCase());
  const format = header?.join(';');
  const signed = format === 'date;description;montant';
  const split = format === 'date;description;débit;crédit' || format === 'date;description;debit;credit';
  if (!signed && !split) throw new Error('En-tête attendu : date;description;montant ou date;description;débit;crédit');
  if (!rows.length) throw new Error('Aucune opération dans le fichier.');
  const amountInCents = (value: string, line: number, allowNegative: boolean): number => {
    const amount = value.trim();
    if (!amount && !allowNegative) return 0;
    if (!(allowNegative ? /^-?\d{1,10}(?:[.,]\d{1,2})?$/ : /^\d{1,10}(?:[.,]\d{1,2})?$/).test(amount)) throw new Error(`Ligne ${line} : montant invalide.`);
    const cents = Math.round(Number(amount.replace(',', '.')) * 100);
    if (!Number.isSafeInteger(cents)) throw new Error(`Ligne ${line} : montant invalide.`);
    return cents;
  };
  return rows.map((values, index) => {
    const line = index + 2;
    if (values.length !== (signed ? 3 : 4)) throw new Error(`Ligne ${line} : nombre de colonnes invalide.`);
    const rawDate = values[0].trim(), description = values[1].trim();
    const frDate = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(rawDate);
    const date = frDate ? `${frDate[3]}-${frDate[2]}-${frDate[1]}` : rawDate;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw new Error(`Ligne ${line} : date invalide (AAAA-MM-JJ ou JJ/MM/AAAA).`);
    if (!description || description.length > 250) throw new Error(`Ligne ${line} : description invalide.`);
    let cents: number;
    if (signed) cents = amountInCents(values[2], line, true);
    else {
      const debit = amountInCents(values[2], line, false), credit = amountInCents(values[3], line, false);
      if (debit > 0 && credit > 0) throw new Error(`Ligne ${line} : débit et crédit ne peuvent pas être simultanés.`);
      cents = credit - debit;
    }
    if (cents === 0) throw new Error(`Ligne ${line} : montant invalide.`);
    return { date, description, cents };
  });
}

/** Candidate suggestions only: equal date, direction and amount, never an automatic match. */
export function statementCandidates(row: StatementRow, entries: LedgerCandidate[]): LedgerCandidate[] {
  return entries.filter(entry => entry.date === row.date && entry.cents === row.cents);
}

/** A stable digest of the exact decoded file; no statement contents are sent. */
export async function statementDigest(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join('');
}
