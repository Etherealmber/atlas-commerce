/** Summarize the already-loaded dashboard products without allocating filtered copies. */
export function summarizeDashboardStock<T extends { stock_quantity?: unknown; stock?: unknown; low_stock_threshold?: unknown; min_stock?: unknown }>(products: T[]): { count: number; lowCount: number; lowList: T[] } {
  let lowCount = 0;
  const lowList: T[] = [];
  for (const product of products) {
    if (Number(product.stock_quantity ?? product.stock ?? 0) < Number(product.low_stock_threshold ?? product.min_stock ?? 5)) {
      lowCount++;
      if (lowList.length < 5) lowList.push(product);
    }
  }
  return { count: products.length, lowCount, lowList };
}
