import type { Env } from '../env';

const RIVET_HOST = 'haytamhgghts02-api.onrivet.dev';

export interface RivetClientConfig {
  endpoint: string;
  token: string;
}

/** Accept only the configured Rivet cluster and a server-side token. */
export function rivetConfig(env: Pick<Env, 'RIVET_ENDPOINT' | 'RIVET_TOKEN'>): RivetClientConfig | null {
  const token = String(env.RIVET_TOKEN || '').trim();
  const endpoint = String(env.RIVET_ENDPOINT || `https://${RIVET_HOST}`).trim();
  if (!token) return null;

  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.hostname !== RIVET_HOST || url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    return { endpoint: url.origin, token };
  } catch {
    return null;
  }
}
