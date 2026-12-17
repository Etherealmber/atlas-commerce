// Pure create-input predicate shared by the actor and Worker diagnostics.
// This does not inspect or mutate actor state.
export function validQrCreateInput(input, now) {
  const token = input?.token, username = input?.username, role = input?.role, createdBy = input?.created_by;
  const requestId = input?.request_id == null ? null : input.request_id;
  const expiresAt = Number(input?.expires_at);
  const text = (v, max, empty = false) => typeof v === 'string' && v.length <= max && (empty || v.length > 0);
  if (typeof token !== 'string' || !/^(?:[a-f0-9]{48}|[a-f0-9]{64})$/.test(token) ||
      !text(username, 64, true) || !text(role, 32, true) || !text(createdBy, 128) ||
      (requestId !== null && !text(requestId, 128)) || !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now || expiresAt > now + 15 * 60 * 1000) return false;
  if (createdBy === 'pc-login' && (username || role || requestId)) return false;
  if (createdBy === 'desktop-v3' && (!requestId || username || role)) return false;
  return !(createdBy !== 'pc-login' && createdBy !== 'desktop-v3' && (!username || !role || requestId));
}

// Status-to-code mapping only. Does not read or update actor state.
export function qrTerminalCode(status) {
  if (status === 'expired') return 'EXPIRED';
  if (status === 'denied') return 'DENIED';
  if (status === 'consumed') return 'USED';
  return null;
}

// Status-only gates used after terminal checks; does not predict DB updates.
export function qrStatusEligibility(action, status) {
  if (action === 'claim' || action === 'bind') return status === 'pending' || status === 'claimed' ? null : 'USED';
  if (action === 'approve') return status === 'claimed' ? null : 'NOT_CLAIMED';
  if (action === 'consume') return status === 'approved' ? null : 'WAIT';
  return 'INVALID_ACTION';
}

// Pure predicates only; callers must still guard and commit actor updates atomically.
export function qrHasReservation(reservedAt, expiresAt, now) {
  return reservedAt !== null && reservedAt !== undefined && now <= Number(expiresAt) + 30000;
}
export function qrOtherDevice(status, stored, incoming) {
  return !!(status === 'claimed' && stored && stored !== incoming);
}
export function qrCanReview(creator, username, role) {
  return creator === username || role === 'owner' || role === 'admin';
}
export function qrConsumeDeviceMismatch(creator, stored, incoming) {
  return !!(creator !== 'pc-login' && stored && stored !== incoming);
}
