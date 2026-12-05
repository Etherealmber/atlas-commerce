import { describe, expect, it } from 'vitest';
import { runAssistTool } from '../lib/agent';
import { atlasAgentSystem } from '../lib/assist';

function env(currency: string | null, failSettings = false) {
  const queries: string[] = [];
  const db = { prepare(sql: string) {
    queries.push(sql);
    const stmt = { bind: () => stmt, first: async () => {
      if (sql.includes('SELECT currency FROM company_settings')) {
        if (failSettings) throw new Error('settings unavailable');
        return currency === null ? null : { currency };
      }
      return { products: 1, clients: 1, inv_today: 0, sales_today: 0, unpaid: 123, open_quotes: 0, low_stock: 0, actions_pending: 0 };
    } };
    return stmt;
  } };
  return { worker: { DB: db } as any, queries };
}

describe('Agent monetary context', () => {
  it.each([['MAD', 'MAD'], ['DH', 'MAD'], ['EUR', 'EUR'], [null, 'MAD']])('attaches company currency to dashboard amounts: %s', async (configured, expected) => {
    const { worker } = env(configured);
    const result = await runAssistTool(worker, 'get_dashboard_snapshot', {}, 'owner');
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ currency: expected, sales_today: 0, unpaid: 123 });
    const close = await runAssistTool(worker, 'draft_day_close_report', {}, 'owner');
    expect((close.data as any).template_fr).toContain(`Impayés ouverts : 123 ${expected}`);
  });
  it('does not invent a currency when company settings cannot be read', async () => {
    const { worker } = env(null, true);
    const result = await runAssistTool(worker, 'get_dashboard_snapshot', {}, 'owner');
    expect((result.data as any).currency).toBeNull();
    const close = await runAssistTool(worker, 'draft_day_close_report', {}, 'owner');
    expect((close.data as any).template_fr).toContain('123 (devise indisponible)');
  });
  it('does not expose financial data or fetch company currency for stock-only users', async () => {
    const { worker, queries } = env('MAD');
    const result = await runAssistTool(worker, 'get_dashboard_snapshot', {}, 'stock');
    expect(result.ok).toBe(true);
    expect(result.data).not.toHaveProperty('currency');
    expect(result.data).not.toHaveProperty('sales_today');
    expect(queries.some(sql => sql.includes('SELECT currency'))).toBe(false);
  });
  it('instructs both chat routes to use supplied currency, without conversion or overriding explicit foreign amounts', () => {
    const system = atlasAgentSystem({ role: 'owner', username: 'test' });
    expect(system).toContain('devise explicitement fournie');
    expect(system).toContain('Ne convertis pas');
    expect(system).toContain('devises étrangères explicitement mentionnées');
  });
});
