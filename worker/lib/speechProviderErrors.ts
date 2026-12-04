/** Translate provider failures without exposing response bodies, credentials or text. */
export type SpeechProviderFailure = { ok: false; status: 429 | 502; code: 'SPEECH_RATE_LIMITED' | 'SPEECH_PROVIDER_AUTH' | 'SPEECH_PROVIDER_QUOTA' | 'SPEECH_PROVIDER_REQUEST' | 'SPEECH_UNAVAILABLE' };
export function speechProviderFailure(provider: 'groq' | 'speechify', status: number): SpeechProviderFailure {
  console.warn('[agent-speech-provider]', { provider, status });
  if (status === 429) return { ok: false, status: 429, code: 'SPEECH_RATE_LIMITED' };
  if (status === 401 || status === 403) return { ok: false, status: 502, code: 'SPEECH_PROVIDER_AUTH' };
  if (status === 402) return { ok: false, status: 502, code: 'SPEECH_PROVIDER_QUOTA' };
  if (status >= 400 && status < 500) return { ok: false, status: 502, code: 'SPEECH_PROVIDER_REQUEST' };
  return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
}
