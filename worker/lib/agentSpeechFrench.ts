/**
 * French Agent speech.
 *
 * Default: the Workers AI binding (`AI`) declared in wrangler.jsonc, so the
 * feature works with no URL, token or extra hosting to configure. Optional:
 * the separate self-hosted Piper service (services/french-speech), used only
 * when Workers AI is absent and SPEECH_SELFHOST_URL is configured.
 */
import { selfHostedSpeechChunks, normalizeFrenchVoice, FRENCH_VOICES, selfHostedSpeechUrl, hostedSpeechToken } from './agentSpeechSelfHosted';

export const WORKERS_AI_FRENCH_VOICE = 'fr-FR-melotts';
const WORKERS_AI_MODEL = '@cf/myshell-ai/melotts';
const MAX_BASE64 = 2_800_000;

export type FrenchMode = 'ai' | 'selfhosted';
export type FrenchResult =
  | { ok: true; audio: string; mime: string; chunks: number; truncated: boolean; voice: string }
  | { ok: false; status: 429 | 502; code: 'SPEECH_RATE_LIMITED' | 'SPEECH_UNAVAILABLE' };

export function frenchSpeechMode(env: any): FrenchMode | null {
  if (Object.prototype.hasOwnProperty.call(env || {}, 'AI') && typeof env?.AI?.run === 'function') return 'ai';
  if (selfHostedSpeechUrl(env)) return 'selfhosted';
  return null;
}

export function frenchVoices(env: any): readonly string[] {
  const mode = frenchSpeechMode(env);
  return mode === 'ai' ? [WORKERS_AI_FRENCH_VOICE] : mode === 'selfhosted' ? FRENCH_VOICES : [WORKERS_AI_FRENCH_VOICE, ...FRENCH_VOICES];
}

export function resolveFrenchVoice(env: any, requested: unknown): string {
  const voices = frenchVoices(env);
  return voices.includes(String(requested || '')) ? String(requested) : voices[0];
}

const isBase64 = (value: string) => value.length > 64 && value.length <= MAX_BASE64 && /^[A-Za-z0-9+/]+={0,2}$/.test(value);

async function viaWorkersAi(env: any, text: string): Promise<FrenchResult> {
  const chunks = selfHostedSpeechChunks(text);
  const parts: string[] = [];
  for (const chunk of chunks) {
    let output: any;
    try {
      output = await env.AI.run(WORKERS_AI_MODEL, { prompt: chunk, lang: 'fr' });
    } catch (error: any) {
      return /429|rate|limit|quota|capacity/i.test(String(error?.message || ''))
        ? { ok: false, status: 429, code: 'SPEECH_RATE_LIMITED' }
        : { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
    }
    const audio = typeof output?.audio === 'string' ? output.audio.replace(/^data:audio\/[a-z0-9.+-]+;base64,/i, '') : '';
    if (!isBase64(audio)) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
    parts.push(audio);
  }
  const sent = chunks.reduce((sum, chunk) => sum + Array.from(chunk).length, 0);
  return { ok: true, audio: parts.join(''), mime: 'audio/mpeg', chunks: parts.length, truncated: sent < Array.from(text).length, voice: WORKERS_AI_FRENCH_VOICE };
}

async function viaSelfHosted(env: any, text: string, voice: string): Promise<FrenchResult> {
  const endpoint = selfHostedSpeechUrl(env);
  if (!endpoint) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
  const chunks = selfHostedSpeechChunks(text);
  const parts: string[] = [];
  let mime = 'audio/wav';
  for (const chunk of chunks) {
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hostedSpeechToken(env)}` },
        body: JSON.stringify({ text: chunk, voice: normalizeFrenchVoice(voice), language: 'fr' }),
      });
    } catch { return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' }; }
    if (response.status === 429) return { ok: false, status: 429, code: 'SPEECH_RATE_LIMITED' };
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok || !/audio|octet-stream/i.test(contentType)) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.length < 64 || buffer.length > 2_000_000) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
    if (/mpeg/i.test(contentType)) mime = 'audio/mpeg';
    let binary = ''; for (let i = 0; i < buffer.length; i += 0x8000) binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
    parts.push(btoa(binary));
  }
  const sent = chunks.reduce((sum, chunk) => sum + Array.from(chunk).length, 0);
  return { ok: true, audio: parts.join(''), mime, chunks: parts.length, truncated: sent < Array.from(text).length, voice: normalizeFrenchVoice(voice) };
}

/** Bounded French synthesis; the caller reserves the character budget first. */
export async function synthesizeFrench(env: any, text: string, voice: string): Promise<FrenchResult> {
  const mode = frenchSpeechMode(env);
  if (mode === 'ai') return viaWorkersAi(env, text);
  if (mode === 'selfhosted') return viaSelfHosted(env, text, voice);
  return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
}

/** Characters actually sent to the provider, for the reservation and refund paths. */
export function frenchSpeechChars(text: string): number {
  return selfHostedSpeechChunks(text).reduce((sum, chunk) => sum + Array.from(chunk).length, 0);
}
