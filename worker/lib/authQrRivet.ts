import { createClient } from 'rivetkit/client';
import type { RivetClientConfig } from './rivetConfig';
import { rivetConfig } from './rivetConfig';

export const AUTH_QR_ACTOR_KEY = ['atlas-auth-qr-v1'] as const;

export type AuthQrStatus = 'pending' | 'claimed' | 'approved' | 'denied' | 'consumed' | 'expired';
export type AuthQrSession = {
  token: string;
  username: string;
  role: string;
  created_by: string;
  status: AuthQrStatus;
  claim_fingerprint: string;
  claim_ua: string;
  claim_ip: string;
  expires_at: number;
  consumed_at: number | null;
  created_at: number;
  request_id: string | null;
  /** Present on request-ID reads; true only while a desktop D1 exchange is reserved. */
  exchange_reserved?: boolean;
};
type Result<T = AuthQrSession> = { ok: boolean; code?: string; data?: T };

export type AuthQrActor = {
  health: () => Promise<{ ok: boolean; schema?: number }>;
  create: (input: {
    token: string; username: string; role: string; created_by: string; expires_at: number;
    request_id?: string | null; expire_previous?: boolean; now?: number;
  }) => Promise<Result>;
  get: (input: { token: string; now?: number }) => Promise<Result>;
  getByRequestId: (input: { request_id: string; now?: number }) => Promise<Result>;
  claim: (input: { token: string; fingerprint: string; user_agent: string; ip: string; now?: number }) => Promise<Result>;
  bindPhone: (input: {
    token: string; username: string; role: string; fingerprint: string; user_agent: string; ip: string; confirm: boolean; now?: number;
  }) => Promise<Result>;
  approve: (input: { token: string; username: string; role: string; now?: number }) => Promise<Result>;
  deny: (input: { token: string; username: string; role: string; now?: number }) => Promise<Result>;
  consume: (input: { token: string; fingerprint: string; now?: number }) => Promise<Result>;
  reserveDesktopV3: (input: { request_id: string; token: string; username: string; role: string; now?: number }) => Promise<Result>;
  consumeDesktopV3: (input: { request_id: string; token: string; username: string; role: string; now?: number }) => Promise<Result>;
  cancel: (input: { token: string; now?: number }) => Promise<Result>;
};

export type AuthQrClient = {
  authQr?: { getOrCreate: (key: readonly string[]) => AuthQrActor };
};
export type AuthQrActorFactory = (env: { RIVET_ENDPOINT?: string; RIVET_TOKEN?: string }) => AuthQrActor;
export type AuthQrClientFactory = (config: RivetClientConfig) => AuthQrClient;

const defaultClientFactory: AuthQrClientFactory = (config) => createClient(config) as unknown as AuthQrClient;

export function createAuthQrActor(
  env: { RIVET_ENDPOINT?: string; RIVET_TOKEN?: string },
  factory: AuthQrClientFactory = defaultClientFactory,
): AuthQrActor {
  const config = rivetConfig(env);
  if (!config) throw new Error('AUTH_QR_NOT_CONFIGURED');
  let client: AuthQrClient;
  try { client = factory(config); } catch { throw new Error('AUTH_QR_ACTOR_UNAVAILABLE'); }
  const actor = client.authQr?.getOrCreate(AUTH_QR_ACTOR_KEY);
  if (!actor) throw new Error('AUTH_QR_ACTOR_UNAVAILABLE');
  return actor;
}

/** Bound each Actor RPC and discard provider/SQL error text before it reaches a route. */
export async function boundedAuthQrCall<T>(operation: () => Promise<T>, timeoutMs = 4_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    return await Promise.race([
      operation(),
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error('AUTH_QR_TIMEOUT'));
        }, timeoutMs);
      }),
    ]);
  } catch {
    throw new Error(timedOut ? 'AUTH_QR_TIMEOUT' : 'AUTH_QR_UNAVAILABLE');
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
