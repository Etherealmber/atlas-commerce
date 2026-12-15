/** Keep useful server diagnostics for the demo path while retaining stable
 * localized messages for authentication errors. */
export function resolveLoginErrorMessage(
  code: string | undefined,
  serverError: string | undefined,
  reasonMessages: Readonly<Record<string, string>>,
  fallback: string,
): string {
  const serverMessage = typeof serverError === 'string' ? serverError.trim() : '';
  if (code === 'DEMO_UNAVAILABLE' && serverMessage) return serverMessage;
  return (code && reasonMessages[code]) || serverMessage || fallback;
}
