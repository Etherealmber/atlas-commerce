import type { AuthQrActor, AuthQrActorFactory, AuthQrSession, AuthQrStatus } from '../../lib/authQrRivet';

type ActorResult = { ok: boolean; code?: string; data?: AuthQrSession };

const sessions = new Map<string, AuthQrSession>();
const requestTokens = new Map<string, string>();
const TOKEN_RE = /^(?:[a-f0-9]{48}|[a-f0-9]{64})$/;
const TERMINAL = new Set<AuthQrStatus>(['consumed', 'denied', 'expired']);
const EXCHANGE_RESERVATION_GRACE_MS = 30_000;

function result(data: AuthQrSession): ActorResult {
  return { ok: true, data: { ...data } };
}

function error(code: string, data?: AuthQrSession): ActorResult {
  return { ok: false, code, ...(data ? { data: { ...data } } : {}) };
}

function read(token: string, now: number): AuthQrSession | null {
  const row = sessions.get(token);
  if (!row) return null;
  if (!TERMINAL.has(row.status) && now >= row.expires_at &&
    !(row.exchange_reserved && now <= row.expires_at + EXCHANGE_RESERVATION_GRACE_MS)) {
    row.status = 'expired';
    row.exchange_reserved = false;
  }
  return row;
}

function readRequest(requestId: string, now: number): AuthQrSession | null {
  const token = requestTokens.get(requestId);
  return token ? read(token, now) : null;
}

function terminal(row: AuthQrSession): ActorResult | null {
  if (row.status === 'expired') return error('EXPIRED', row);
  if (row.status === 'denied') return error('DENIED', row);
  if (row.status === 'consumed') return error('USED', row);
  return null;
}

const actor: AuthQrActor = {
  health: async () => ({ ok: true, schema: 1 }),
  create: async (input) => {
    const now = Number.isSafeInteger(input.now) ? Number(input.now) : Date.now();
    if (!TOKEN_RE.test(input.token) || !Number.isSafeInteger(input.expires_at) || input.expires_at <= now) return error('INVALID_INPUT');
    if (input.request_id) {
      const existing = readRequest(input.request_id, now);
      if (existing) {
        if (input.created_by !== 'desktop-v3' || existing.created_by !== 'desktop-v3') return error('CONFLICT');
        return terminal(existing) || result(existing);
      }
    }
    if (sessions.has(input.token)) return error('CONFLICT');
    if (input.expire_previous) {
      for (const session of sessions.values()) {
        if (session.created_by === input.created_by && (session.status === 'pending' || session.status === 'claimed')) session.status = 'expired';
      }
    }
    const row: AuthQrSession = {
      token: input.token,
      username: input.username,
      role: input.role,
      created_by: input.created_by,
      status: 'pending',
      claim_fingerprint: '',
      claim_ua: '',
      claim_ip: '',
      expires_at: input.expires_at,
      consumed_at: null,
      created_at: now,
      request_id: input.request_id || null,
      exchange_reserved: false,
    };
    sessions.set(row.token, row);
    if (row.request_id) requestTokens.set(row.request_id, row.token);
    return result(row);
  },
  get: async ({ token, now: requestedNow }) => {
    const row = read(token, requestedNow ?? Date.now());
    return row ? result(row) : error('NOT_FOUND');
  },
  getByRequestId: async ({ request_id, now: requestedNow }) => {
    const row = readRequest(request_id, requestedNow ?? Date.now());
    return row ? result(row) : error('NOT_FOUND');
  },
  claim: async (input) => {
    const row = read(input.token, input.now ?? Date.now());
    if (!row) return error('NOT_FOUND');
    const ended = terminal(row);
    if (ended) return ended;
    if (row.status !== 'pending' && row.status !== 'claimed') return error('USED', row);
    if (row.status === 'claimed' && row.claim_fingerprint && row.claim_fingerprint !== input.fingerprint) return error('OTHER_DEVICE', row);
    row.status = 'claimed';
    row.claim_fingerprint = input.fingerprint;
    row.claim_ua = input.user_agent;
    row.claim_ip = input.ip;
    return result(row);
  },
  bindPhone: async (input) => {
    const row = read(input.token, input.now ?? Date.now());
    if (!row) return error('NOT_FOUND');
    const ended = terminal(row);
    if (ended) return ended;
    if (row.status !== 'pending' && row.status !== 'claimed') return error('USED', row);
    if (row.status === 'claimed' && row.claim_fingerprint && row.claim_fingerprint !== input.fingerprint) return error('OTHER_DEVICE', row);
    row.status = input.confirm ? 'approved' : 'claimed';
    row.username = input.username;
    row.role = input.role;
    row.claim_fingerprint = input.fingerprint;
    row.claim_ua = input.user_agent;
    row.claim_ip = input.ip;
    return result(row);
  },
  approve: async (input) => {
    const row = read(input.token, input.now ?? Date.now());
    if (!row) return error('NOT_FOUND');
    const ended = terminal(row);
    if (ended) return ended;
    if (row.created_by !== input.username && input.role !== 'owner' && input.role !== 'admin') return error('FORBIDDEN');
    if (row.status !== 'claimed') return error('NOT_CLAIMED', row);
    row.status = 'approved';
    return result(row);
  },
  deny: async (input) => {
    const row = read(input.token, input.now ?? Date.now());
    if (!row) return error('NOT_FOUND');
    const ended = terminal(row);
    if (ended) return ended;
    if (row.created_by !== input.username && input.role !== 'owner' && input.role !== 'admin') return error('FORBIDDEN');
    if (row.exchange_reserved) return error('USED');
    row.status = 'denied';
    return result(row);
  },
  consume: async (input) => {
    const row = read(input.token, input.now ?? Date.now());
    if (!row) return error('NOT_FOUND');
    const ended = terminal(row);
    if (ended) return ended;
    if (row.exchange_reserved) return error('USED');
    if (row.created_by === 'desktop-v3') return error('DESKTOP_EXCHANGE_REQUIRED');
    if (row.status !== 'approved') return error('WAIT', row);
    if (row.created_by !== 'pc-login' && row.claim_fingerprint && row.claim_fingerprint !== input.fingerprint) return error('DEVICE_MISMATCH', row);
    if (!row.username) return error('NO_USER', row);
    row.status = 'consumed';
    row.consumed_at = input.now ?? Date.now();
    return result(row);
  },
  reserveDesktopV3: async (input) => {
    const now = input.now ?? Date.now();
    const row = readRequest(input.request_id, now);
    if (!row || row.token !== input.token || row.created_by !== 'desktop-v3') return error('NOT_FOUND');
    const ended = terminal(row);
    if (ended) return ended;
    if (row.status !== 'approved' || row.username !== input.username || row.role !== input.role) return error('NOT_APPROVED');
    if (now >= row.expires_at) return error('EXPIRED');
    row.exchange_reserved = true;
    return result(row);
  },
  consumeDesktopV3: async (input) => {
    const now = input.now ?? Date.now();
    const row = readRequest(input.request_id, now);
    if (!row || row.token !== input.token || row.created_by !== 'desktop-v3') return error('NOT_FOUND');
    const ended = terminal(row);
    if (ended) return ended;
    if (row.status !== 'approved' || row.username !== input.username || row.role !== input.role) return error('NOT_APPROVED');
    if (!row.exchange_reserved || now > row.expires_at + EXCHANGE_RESERVATION_GRACE_MS) return error('NOT_APPROVED');
    row.status = 'consumed';
    row.exchange_reserved = false;
    row.consumed_at = now;
    return result(row);
  },
  cancel: async (input) => {
    const row = read(input.token, input.now ?? Date.now());
    if (!row) return error('NOT_FOUND');
    if (row.status === 'consumed' || row.exchange_reserved) return error('USED');
    if (!TERMINAL.has(row.status)) row.status = 'denied';
    return result(row);
  },
};

export const authQrTestActorFactory: AuthQrActorFactory = () => actor;

export function resetAuthQrTestActor(): void {
  sessions.clear();
  requestTokens.clear();
}
