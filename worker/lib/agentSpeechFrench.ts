import { joinSpeechWav } from './speechWav';
import { speechProviderFailure, speechStageFailure, type SpeechProviderFailure } from './speechProviderErrors';
import { speechChunkResult } from './agentSpeech';

const VOICES = ['isabelle-agent'] as const;
export type FrenchMode = 'speechify';
export type FrenchResult =
  | { ok: true; audio: string; mime: 'audio/wav'; chunks: number; truncated: boolean; voice: string }
  | SpeechProviderFailure;

export function frenchSpeechMode(env: any): FrenchMode | null {
  return typeof env?.SPEECHIFY_API_KEY === 'string' && env.SPEECHIFY_API_KEY.trim() ? 'speechify' : null;
}
export function frenchVoices(_env: any): readonly string[] { return VOICES; }
export function resolveFrenchVoice(_env: any, _requested: unknown): string { return VOICES[0]; }
// One API request per reply; stay below Speechify's 2,000-character limit.
function frenchSpeechText(text: string) { return speechChunkResult(text, 1200, 1); }
export function frenchSpeechChars(text: string): number {
  return frenchSpeechText(text).chunks.reduce((sum, chunk) => sum + Array.from(chunk).length, 0);
}

// Speechify may return formats other than PCM; validate the RIFF structure without rewriting it.
function validWav(bytes: Uint8Array): boolean {
  if (bytes.length < 44) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (i: number) => String.fromCharCode(...bytes.subarray(i, i + 4));
  const end = view.getUint32(4, true) + 8;
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || end !== bytes.length) return false;
  let fmt = false, data = false, i = 12;
  while (i + 8 <= end) {
    const length = view.getUint32(i + 4, true);
    if (length > end - i - 8 || i + 8 + length + (length & 1) > end) return false;
    if (tag(i) === 'fmt ' && length >= 16) fmt = true;
    if (tag(i) === 'data' && length > 0) data = true;
    i += 8 + length + (length & 1);
  }
  return i === end && fmt && data;
}

export async function synthesizeFrench(env: any, text: string, voice: string, fetchImpl: typeof fetch = fetch): Promise<FrenchResult> {
  if (!frenchSpeechMode(env)) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
  const { chunks, truncated } = frenchSpeechText(text);
  if (!chunks.length) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
  try {
    const response = await fetchImpl('https://api.speechify.ai/v1/audio/speech', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.SPEECHIFY_API_KEY.trim()}` },
      body: JSON.stringify({ input: chunks[0], voice_id: resolveFrenchVoice(env, voice), language: 'fr-FR', model: 'simba-3.0', audio_format: 'wav' }),
    });
    if (!response.ok) return speechProviderFailure('speechify', response.status);
    let body: string;
    try { body = await response.text(); } catch { return speechStageFailure('speechify', 'network'); }
    let payload: { audio_data?: unknown; audio_format?: unknown } | null;
    try { payload = JSON.parse(body); } catch { return speechStageFailure('speechify', 'response'); }
    if (!payload || typeof payload !== 'object' || payload.audio_format !== 'wav' || typeof payload.audio_data !== 'string' || payload.audio_data.length > 12_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload.audio_data)) return speechStageFailure('speechify', 'response');
    let decoded: string;
    try { decoded = atob(payload.audio_data); } catch { return speechStageFailure('speechify', 'audio'); }
    if (decoded.length < 44 || decoded.length > 9_000_000 || decoded.slice(0, 4) !== 'RIFF' || decoded.slice(8, 12) !== 'WAVE') return speechStageFailure('speechify', 'audio');
    const bytes = Uint8Array.from(decoded, char => char.charCodeAt(0));
    let audio = payload.audio_data;
    if (!validWav(bytes)) {
      // Some streaming WAV encoders use unknown RIFF and final data lengths.
      // Only repair this explicit sentinel pair; finite malformed WAVs stay invalid.
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let dataSentinel = false;
      if (view.getUint32(4, true) === 0xffffffff) {
        for (let i = 12; i + 8 <= bytes.length;) {
          const size = view.getUint32(i + 4, true);
          const tag = String.fromCharCode(...bytes.subarray(i, i + 4));
          if (tag === 'data' && size === 0xffffffff) { dataSentinel = true; break; }
          if (size > bytes.length - i - 8 || i + 8 + size + (size & 1) > bytes.length) break;
          i += 8 + size + (size & 1);
        }
      }
      const repaired = dataSentinel ? joinSpeechWav([bytes]) : null;
      if (!repaired) return speechStageFailure('speechify', 'audio');
      audio = repaired;
    }
    return { ok: true, audio, mime: 'audio/wav', chunks: 1, truncated, voice: resolveFrenchVoice(env, voice) };
  } catch { return speechStageFailure('speechify', 'network'); }
}
