/** Supabase history cannot safely persist inline images. Keep them in memory
 * for the current conversation only; never put their bytes in the local cache. */
export function agentSnapshotImages(images: unknown, storage: string, sanitize: (value: string) => string): string[] | undefined {
  if (storage !== 'r2' || !Array.isArray(images)) return undefined;
  const result = images.filter((value): value is string => typeof value === 'string').map(sanitize).filter(Boolean).slice(0, 4);
  return result.length ? result : undefined;
}
