/** New Supabase caches are isolated by exact account and API endpoint, without importing ambiguous legacy data. */
export function agentScopedCacheKey(kind: 'messages' | 'pending' | 'threads', storage: 'supabase' | 'supabase-preview', base: string, username: string, threadId = ''): string {
  return `atlas_agent_v2:${kind}:${encodeURIComponent(base)}:${encodeURIComponent(username)}:${storage}:${encodeURIComponent(threadId)}`;
}

/** Active selection is also origin/account scoped, before storage mode discovery. */
export function agentScopedActiveThreadKey(base: string, username: string): string {
  return `atlas_agent_v2:active:${encodeURIComponent(base)}:${encodeURIComponent(username)}`;
}
