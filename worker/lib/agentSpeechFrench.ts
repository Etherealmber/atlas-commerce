import { selfHostedSpeechChunks, normalizeFrenchVoice, FRENCH_VOICES } from './agentSpeechSelfHosted';
import { speechText } from './agentSpeech';
import { joinSpeechWav } from './speechWav';

export type FrenchMode = 'selfhosted';
export type FrenchResult =
  | { ok: true; audio: string; mime: 'audio/wav'; chunks: number; truncated: boolean; voice: string }
  | { ok: false; status: 429 | 502; code: 'SPEECH_RATE_LIMITED' | 'SPEECH_UNAVAILABLE' };

export function frenchSpeechMode(env: any): FrenchMode | null {
  return typeof env?.FRENCH_SPEECH?.idFromName === 'function' && typeof env?.FRENCH_SPEECH?.get === 'function' ? 'selfhosted' : null;
}
export function frenchVoices(_env: any): readonly string[] { return FRENCH_VOICES; }
export function resolveFrenchVoice(_env: any, requested: unknown): string { return normalizeFrenchVoice(requested); }
export function frenchSpeechChars(text: string): number {
  return selfHostedSpeechChunks(text).reduce((sum, chunk) => sum + Array.from(chunk).length, 0);
}

/** Only the Worker's private Durable Object binding can reach the Piper container. */
export async function synthesizeFrench(env: any, text: string, voice: string): Promise<FrenchResult> {
  if (!frenchSpeechMode(env)) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
  const chunks = selfHostedSpeechChunks(text);
  if (!chunks.length) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
  const parts: Uint8Array[] = [];
  let service: any;
  try {
    const namespace = env.FRENCH_SPEECH;
    service = namespace.get(namespace.idFromName('atlas-agent-speech'));
  } catch { return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' }; }
  for (const chunk of chunks) {
    let response: Response;
    try {
      response = await service.fetch('https://french-speech.internal/synthesize', {
        method: 'POST', signal: AbortSignal.timeout(90000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: chunk, voice: normalizeFrenchVoice(voice), language: 'fr' }),
      });
    } catch { return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' }; }
    if (response.status === 429) return { ok: false, status: 429, code: 'SPEECH_RATE_LIMITED' };
    if (!response.ok || !/audio\/wav/i.test(response.headers.get('content-type') || '')) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
    let data: Uint8Array;
    try { data = new Uint8Array(await response.arrayBuffer()); }
    catch { return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' }; }
    if (data.length < 44 || data.length > 2_000_000) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
    parts.push(data);
  }
  const audio = joinSpeechWav(parts);
  if (!audio) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
  const clipped = Array.from(speechText(text)).length > ((200 - 3) * 6) || chunks[chunks.length - 1].endsWith('Réponse abrégée.');
  return { ok: true, audio, mime: 'audio/wav', chunks: parts.length, truncated: clipped, voice: normalizeFrenchVoice(voice) };
}
