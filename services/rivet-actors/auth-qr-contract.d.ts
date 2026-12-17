export function validQrCreateInput(input: any, now: number): boolean;
export function qrTerminalCode(status: unknown): 'EXPIRED' | 'DENIED' | 'USED' | null;
export function qrStatusEligibility(action: string, status: unknown): 'USED' | 'NOT_CLAIMED' | 'WAIT' | 'INVALID_ACTION' | null;
export function qrHasReservation(reservedAt: unknown, expiresAt: unknown, now: number): boolean;
export function qrOtherDevice(status: unknown, stored: unknown, incoming: unknown): boolean;
export function qrCanReview(creator: unknown, username: unknown, role: unknown): boolean;
export function qrConsumeDeviceMismatch(creator: unknown, stored: unknown, incoming: unknown): boolean;
