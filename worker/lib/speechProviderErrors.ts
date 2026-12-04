/** Translate provider failures without exposing response bodies, credentials or text. */
export type SpeechProviderFailure = { ok: false; status: 429 | 502; code: 'SPEECH_RATE_LIMITED' | 'SPEECH_PROVIDER_AUTH' | 'SPEECH_PROVIDER_QUOTA' | 'SPEECH_PROVIDER_REQUEST' | 'SPEECH_UNAVAILABLE' | 'SPEECH_PROVIDER_NETWORK' | 'SPEECH_PROVIDER_RESPONSE' | 'SPEECH_AUDIO_INVALID' };
export function speechProviderFailure(provider: 'groq' | 'speechify', status: number): SpeechProviderFailure {
  console.warn('[agent-speech-provider]', { provider, status });
  if (status === 429) return { ok: false, status: 429, code: 'SPEECH_RATE_LIMITED' };
  if (status === 401 || status === 403) return { ok: false, status: 502, code: 'SPEECH_PROVIDER_AUTH' };
  if (status === 402) return { ok: false, status: 502, code: 'SPEECH_PROVIDER_QUOTA' };
  if (status >= 400 && status < 500) return { ok: false, status: 502, code: 'SPEECH_PROVIDER_REQUEST' };
  return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
}

/** Only a fixed provider and failure stage are logged: never text, response bodies or credentials. */
export function speechStageFailure(provider: 'groq' | 'speechify', stage: 'network' | 'response' | 'audio'): SpeechProviderFailure {
  console.warn('[agent-speech-provider]', { provider, stage });
  return { ok: false, status: 502, code: stage === 'network' ? 'SPEECH_PROVIDER_NETWORK' : stage === 'response' ? 'SPEECH_PROVIDER_RESPONSE' : 'SPEECH_AUDIO_INVALID' };
}
