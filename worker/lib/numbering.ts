import type { Env } from '../env';
import { reserveBusinessNumber } from './numberSequences';

/**
 * Document numbering (FA / DEV / VR / ACH / REC / WR).
 * D1 owns the shared sequence so concurrent Workers reserve distinct values.
 * `env` is retained in the signature for existing call sites; no DO binding is used.
 */
export async function nextDocumentNumber(
  db: D1Database,
  kind: 'invoice' | 'quote' | 'bill' | 'receipt' | 'credit_note' | 'quick_sale',
  settings: any,
  _env?: Env,
): Promise<string> {
  const defaultPrefixes: Record<string, string> = {
    invoice: 'FA-',
    quote: 'DEV-',
    bill: 'ACH-',
    receipt: 'REC-',
    credit_note: 'WR-',
    quick_sale: 'VR-',
  };
  const prefixMap: Record<string, string> = {
    invoice: settings?.invoice_prefix || defaultPrefixes.invoice,
    quote: settings?.quote_prefix || defaultPrefixes.quote,
    bill: settings?.bill_prefix || defaultPrefixes.bill,
    receipt: settings?.receipt_prefix || defaultPrefixes.receipt,
    credit_note: settings?.credit_prefix || defaultPrefixes.credit_note,
    quick_sale: settings?.quick_sale_prefix || defaultPrefixes.quick_sale,
  };
  const counterMap: Record<string, string> = {
    invoice: 'next_invoice_number',
    quote: 'next_quote_number',
    bill: 'next_bill_number',
    receipt: 'next_receipt_number',
    credit_note: 'next_credit_number',
    quick_sale: 'next_quick_sale_number',
  };
  const tableMap: Record<string, string> = {
    invoice: 'invoices',
    quote: 'invoices',
    bill: 'bills',
    receipt: 'receipts',
    credit_note: 'invoices',
    quick_sale: 'invoices',
  };
  const style = String(settings?.numbering_style || 'prefix_year').trim();
  const year = new Date().getFullYear();
  const requestedPad = Number(settings?.numbering_pad || 4);
  const pad = Number.isFinite(requestedPad) ? Math.max(3, Math.min(6, Math.floor(requestedPad))) : 4;
  const prefix = String(prefixMap[kind] || '').trim();
  const rawCounter = Number(settings?.[counterMap[kind]] ?? 1);
  let floor = Number.isSafeInteger(rawCounter) && rawCounter >= 1 ? rawCounter : 1;

  // Imported or manually-created documents may be newer than the saved
  // settings. Seed the D1 sequence above the highest existing value.
  try {
    const table = tableMap[kind];
    const likePattern = style === 'year_seq' || style === 'year_slash'
      ? `${year}%`
      : prefix ? `${prefix}%` : '%';
    const { results } = await db.prepare(`SELECT number FROM ${table} WHERE number LIKE ?`).bind(likePattern).all();
    let maxFound = 0;
    for (const row of (results || []) as any[]) {
      const number = String(row.number || '');
      const match = number.match(/(\d+)\s*$/);
      if (!match) continue;
      if ((style === 'year_seq' || style === 'year_slash' || style === 'prefix_year' || style === 'prefix_year_slash') && !number.includes(String(year))) continue;
      const value = Number(match[1]);
      if (Number.isSafeInteger(value) && value > maxFound) maxFound = value;
    }
    if (maxFound >= floor) floor = maxFound + 1;
  } catch {
    // A query failure should not prevent the D1 sequence from serving; the
    // unique check below remains fail-closed if an existing number collides.
  }

  const formatNum = (counter: number) => {
    const seq = String(counter).padStart(pad, '0');
    switch (style) {
      case 'year_seq':
        return `${year}-${seq}`;
      case 'year_slash':
        return `${year}/${seq}`;
      case 'prefix_year_slash':
        return `${prefix.replace(/[-/]+$/, '')}/${year}/${seq}`;
      case 'prefix_pad5':
        return `${prefix}${String(counter).padStart(5, '0')}`;
      case 'prefix_year':
      default:
        return `${prefix.replace(/[-/]+$/, '')}-${year}-${seq}`;
    }
  };

  const series = `document:${kind}:${year}`;
  const table = tableMap[kind];
  let counter = await reserveBusinessNumber(db, series, floor);
  // Keep compatibility with documents created outside this allocator. The
  // atomic sequence normally makes this loop unnecessary; a clash advances
  // the shared D1 reservation before trying again.
  for (let attempt = 0; attempt < 25; attempt++) {
    const number = formatNum(counter);
    const clash = await db.prepare(`SELECT id FROM ${table} WHERE number = ? LIMIT 1`).bind(number).first();
    if (!clash) return number;
    if (counter >= Number.MAX_SAFE_INTEGER - 1) break;
    counter = await reserveBusinessNumber(db, series, counter + 1);
  }
  throw new Error('DOCUMENT_NUMBER_SEQUENCE_EXHAUSTED');
}
