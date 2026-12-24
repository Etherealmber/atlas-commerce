/** Local demo cache keys never contain credentials and are scoped to the signed
 * sandbox identity and generation, not the shared demo username. */
export function demoAgentPrefix(token: string | null): string | null {
  const match = /^atlasdemo\.([a-f0-9]{16,64})\.(\d+)\.(\d{10,15})\.[a-f0-9]{40}(?:\.do)?~/.exec(token || '');
  return match ? `atlas_demo_agent:${match[3]}:${match[1]}:${match[2]}:` : null;
}

export function clearDemoAgentCache(token?: string | null, now = Date.now()): void {
  const current = demoAgentPrefix(token || null);
  for (const store of [localStorage, sessionStorage]) {
    try {
      for (let i = store.length - 1; i >= 0; i--) {
        const key = store.key(i) || '';
        const match = /^atlas_demo_agent:(\d{10,15}):/.exec(key);
        if (match && ((current && key.startsWith(current)) || Number(match[1]) <= now)) store.removeItem(key);
      }
    } catch { /* storage unavailable */ }
  }
}
