import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('uses distinct document, refund and receipt icons in desktop sales navigation', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  const pathFor = (route: string) => {
    const start = app.indexOf(`<NavLink to="${route}"`);
    expect(start).toBeGreaterThanOrEqual(0);
    const link = app.slice(start, app.indexOf('</NavLink>', start));
    return link.match(/<NavIcon d="([^"]+)"/)?.[1];
  };
  const quote = pathFor('/quotes');
  const invoice = pathFor('/invoices');
  const refund = pathFor('/reimbursements');
  const receipt = pathFor('/receipts');
  expect(quote).toMatch(/^M8 4H6/); // clipboard for a quote
  expect(invoice).toMatch(/^M14 2H6/); // folded-corner document
  expect(refund).toMatch(/^M3 12a9/); // circular return arrow
  expect(receipt).toMatch(/^M6 3h12v18l/); // serrated receipt
  expect(new Set([quote, invoice, refund, receipt]).size).toBe(4);
});
