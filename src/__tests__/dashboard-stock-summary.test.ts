import { describe, expect, it } from 'vitest';
import { summarizeDashboardStock } from '../lib/dashboardStock';

describe('dashboard stock summary', () => {
  it('counts all low-stock items and retains only the first five in order', () => {
    const products = Array.from({ length: 12 }, (_, id) => ({ id, stock_quantity: id, low_stock_threshold: 10 }));
    const result = summarizeDashboardStock(products);
    expect(result.count).toBe(12);
    expect(result.lowCount).toBe(10);
    expect(result.lowList.map(p => p.id)).toEqual([0, 1, 2, 3, 4]);
  });
  it('preserves fallback fields, zero thresholds and the strict below-threshold rule', () => {
    const products = [
      { stock: 2, min_stock: 3 },
      { stock_quantity: 3, low_stock_threshold: 3 },
      { stock_quantity: 0, low_stock_threshold: 0 },
      {},
    ];
    expect(summarizeDashboardStock(products)).toEqual({ count: 4, lowCount: 2, lowList: [products[0], products[3]] });
    expect(summarizeDashboardStock([])).toEqual({ count: 0, lowCount: 0, lowList: [] });
  });
});
