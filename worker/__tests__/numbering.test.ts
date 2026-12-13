import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { nextDocumentNumber } from '../lib/numbering';

afterEach(() => {});

function makeD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT UNIQUE NOT NULL);
    CREATE TABLE bills (id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT UNIQUE NOT NULL);
    CREATE TABLE receipts (id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT UNIQUE NOT NULL);
  `);
  const db: any = {
    prepare(sql: string) {
      let values: unknown[] = [];
      return {
        bind(...args: unknown[]) { values = args; return this; },
        async run() {
          const result = sqlite.prepare(sql).run(...values as any[]);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
        async first() { return sqlite.prepare(sql).get(...values as any[]) || null; },
        async all() { return { results: sqlite.prepare(sql).all(...values as any[]) }; },
      };
    },
  };
  return { db, sqlite };
}

const currentYear = new Date().getFullYear();
const invoiceSettings = (overrides: Record<string, unknown> = {}) => ({
  invoice_prefix: 'FA-', numbering_style: 'prefix_year', numbering_pad: 4, next_invoice_number: 1, ...overrides,
});

it('reserves distinct invoice numbers atomically across concurrent calls without a Durable Object', async () => {
  const { db, sqlite } = makeD1();
  try {
    const legacyEnv = Object.defineProperty({}, 'NUMBER_HUB', { get() { throw new Error('legacy Durable Object accessed'); } });
    const numbers = await Promise.all(Array.from({ length: 32 }, () => nextDocumentNumber(db, 'invoice', invoiceSettings(), legacyEnv as any)));
    expect(new Set(numbers).size).toBe(32);
    expect(numbers).toEqual(expect.arrayContaining([`FA-${currentYear}-0001`, `FA-${currentYear}-0032`]));
    expect(sqlite.prepare('SELECT next_value FROM business_number_sequences WHERE series = ?').get(`document:invoice:${currentYear}`)).toEqual({ next_value: 33 });
  } finally {
    sqlite.close();
  }
});

it('seeds from existing documents and honors a higher configured floor', async () => {
  const { db, sqlite } = makeD1();
  try {
    sqlite.prepare('INSERT INTO invoices(number) VALUES (?)').run(`FA-${currentYear}-0042`);
    expect(await nextDocumentNumber(db, 'invoice', invoiceSettings())).toBe(`FA-${currentYear}-0043`);
    expect(await nextDocumentNumber(db, 'invoice', invoiceSettings({ next_invoice_number: 100 }))).toBe(`FA-${currentYear}-0100`);
    expect(sqlite.prepare('SELECT next_value FROM business_number_sequences WHERE series = ?').get(`document:invoice:${currentYear}`)).toEqual({ next_value: 101 });
  } finally {
    sqlite.close();
  }
});

it('keeps document families on independent D1 sequences and supports the configured formats', async () => {
  const { db, sqlite } = makeD1();
  try {
    const firstInvoice = await nextDocumentNumber(db, 'invoice', invoiceSettings());
    const firstQuote = await nextDocumentNumber(db, 'quote', { quote_prefix: 'DEV-', numbering_style: 'prefix_pad5', numbering_pad: 4, next_quote_number: 7 });
    const firstBill = await nextDocumentNumber(db, 'bill', { bill_prefix: 'ACH-', numbering_style: 'year_slash', numbering_pad: 3, next_bill_number: 1 });
    expect(firstInvoice).toBe(`FA-${currentYear}-0001`);
    expect(firstQuote).toBe('DEV-00007');
    expect(firstBill).toBe(`${currentYear}/001`);
    expect(sqlite.prepare('SELECT series, next_value FROM business_number_sequences ORDER BY series').all()).toEqual([
      { series: `document:bill:${currentYear}`, next_value: 2 },
      { series: `document:invoice:${currentYear}`, next_value: 2 },
      { series: `document:quote:${currentYear}`, next_value: 8 },
    ]);
  } finally {
    sqlite.close();
  }
});
