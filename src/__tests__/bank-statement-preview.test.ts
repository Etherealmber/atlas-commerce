import { describe, expect, it } from 'vitest';
import { parseStatementCsv, statementCandidates, statementDigest } from '../lib/bankStatementPreview';

describe('local bank statement preview', () => {
  it('uses a stable digest and distinguishes changed files', async () => {
    expect(await statementDigest('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await statementDigest('abc')).not.toBe(await statementDigest('abc\n'));
  });
  it('parses signed decimal amounts, quoted separators and escaped quotes', () => {
    expect(parseStatementCsv('\ufeffdate;description;montant\r\n2026-10-02;"Facture; ""A""";-123,45\r\n2026-10-03;Virement;23.10')).toEqual([
      { date: '2026-10-02', description: 'Facture; "A"', cents: -12345 },
      { date: '2026-10-03', description: 'Virement', cents: 2310 },
    ]);
  });
  it('accepts a BOM before a quoted first header', () => {
    expect(parseStatementCsv('\ufeff"date";description;montant\n2026-01-02;x;-12.50')[0].cents).toBe(-1250);
  });
  it('supports explicit debit and credit columns and French dates without guessing signs', () => {
    expect(parseStatementCsv('date;description;débit;crédit\n02/10/2026;Achat;15,20;\n2026-10-03;Virement;;42.50')).toEqual([
      { date: '2026-10-02', description: 'Achat', cents: -1520 },
      { date: '2026-10-03', description: 'Virement', cents: 4250 },
    ]);
    expect(() => parseStatementCsv('date;description;debit;credit\n01/01/2026;x;1;2')).toThrow();
    expect(() => parseStatementCsv('date;description;debit;credit\n01/01/2026;x;-1;')).toThrow();
  });
  it('rejects malformed, ambiguous and oversized data rather than guessing', () => {
    for (const text of ['date,description,montant\n2026-10-01,x,2', 'date;description;montant\n2026-02-30;x;2', 'date;description;montant\n2026-01-01;x;1,234', 'date;description;montant\n2026-01-01;"x;2', 'date;description;montant\n2026-01-01;x;0']) {
      expect(() => parseStatementCsv(text)).toThrow();
    }
    expect(() => parseStatementCsv('date;description;montant\n' + '2026-01-01;x;1\n'.repeat(501))).toThrow();
  });
  it('only suggests exact date, direction and amount and exposes ambiguous candidates', () => {
    const row = { date: '2026-01-02', description: 'test', cents: -1000 };
    const entries = [
      { id: 1, date: '2026-01-02', description: 'a', cents: -1000 },
      { id: 2, date: '2026-01-02', description: 'b', cents: -1000 },
      { id: 3, date: '2026-01-02', description: 'c', cents: 1000 },
      { id: 4, date: '2026-01-03', description: 'd', cents: -1000 },
    ];
    expect(statementCandidates(row, entries).map(e => e.id)).toEqual([1, 2]);
  });
});
