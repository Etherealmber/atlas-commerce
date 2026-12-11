/**
 * Coordinated delete: D1 rows + R2 objects + KV cache invalidation.
 */
import { invalidateDashboardCache, type CacheProviderBindings } from './cache';
/**
 * Product URLs may be shared by products, variants or pending requests. D1
 * reference checks cannot be atomic with R2 deletes, so deleting an object
 * here could break a concurrent or legacy reference. Keep all objects until a
 * separately fenced, audited garbage-collection process exists.
 */
export async function deleteProductImagesFromR2(
  db: D1Database,
  _images: R2Bucket | undefined,
  _env: { CDN_BASE?: string },
  productId: string | number
): Promise<number> {
  try {
    await db.prepare(`DELETE FROM product_images WHERE product_id = ?`).bind(productId).run();
  } catch {
    /* preserve existing best-effort behavior where catalog tables are absent */
  }
  return 0;
}

export async function afterBusinessMutation(
  kv: KVNamespace | undefined,
  hub?: DurableObjectNamespace,
  env?: CacheProviderBindings,
): Promise<void> {
  await invalidateDashboardCache(kv, hub, env);
}

/** List R2 objects under a prefix (for admin inventory / catalog of stored files). */
export async function listR2Prefix(
  bucket: R2Bucket | undefined,
  prefix: string,
  limit = 50
): Promise<{ key: string; size: number; uploaded: string }[]> {
  if (!bucket) return [];
  try {
    const listed = await bucket.list({ prefix, limit: Math.min(1000, limit) });
    return (listed.objects || []).map((o) => ({
      key: o.key,
      size: o.size,
      uploaded: o.uploaded?.toISOString?.() || String(o.uploaded || ''),
    }));
  } catch {
    return [];
  }
}
