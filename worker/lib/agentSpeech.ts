import { joinSpeechWav } from './speechWav';
/** Groq Orpheus text-to-speech: fixed catalogue, bounded chunks, no client URLs. */
export const SPEECH_MAX_CHARS = 200;
export const SPEECH_MAX_REQUESTS = 6;
const MIN_REQUEST_CHARS = 12;

export const SPEECH_MODELS = [
  { id: 'canopylabs/orpheus-v1-english', language: 'en', label: 'English', voices: ['autumn', 'diana', 'hannah', 'austin', 'daniel', 'troy'] },
  { id: 'canopylabs/orpheus-arabic-saudi', language: 'ar', label: 'العربية (السعودية)', voices: ['abdullah', 'fahad', 'sultan', 'lulwa', 'noura', 'reem'] },
] as const;

export type SpeechLanguage = 'en' | 'ar';
export type SpeechModel = typeof SPEECH_MODELS[number];
export type SpeechSettings = { language: SpeechLanguage; voice: string };

export function speechModelFor(language: unknown): SpeechModel | undefined {
  return SPEECH_MODELS.find(model => model.language === language);
}

/** Only a documented language/voice pair is accepted; never a caller-supplied model id. */
export function normalizeSpeechSettings(language: unknown, voice: unknown): SpeechSettings | undefined {
  const model = speechModelFor(language);
  if (!model || typeof voice !== 'string') return undefined;
  return { language: model.language, voice: (model.voices as readonly string[]).includes(voice) ? voice : model.voices[0] };
}

/** Speaker tags count towards the 200-character cap and are removed before sending text. */
export function speechText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split on sentence/language boundaries so every request stays under Groq's limit. */
export function speechChunkResult(text: string, limit = SPEECH_MAX_CHARS, maxRequests = SPEECH_MAX_REQUESTS): { chunks: string[]; truncated: boolean } {
  const clean = speechText(text);
  if (!clean) return { chunks: [], truncated: false };
  const budget = (limit - 3) * maxRequests;
  let clipped = false;
  let source = clean;
  if (Array.from(source).length > budget) {
    source = Array.from(source).slice(0, budget).join('');
    clipped = true;
  }
  const pieces = source.split(/(?<=[.!?。！？؛])\s+|(?<=[،,])\s+/u);
  const out: string[] = [];
  for (const piece of pieces) {
    let rest = piece.trim();
    while (rest) {
      if (Array.from(rest).length <= limit) { out.push(rest); break; }
      const chars = Array.from(rest);
      let cut = limit;
      const space = chars.slice(0, limit).lastIndexOf(' ');
      if (space >= limit / 2) cut = space;
      out.push(chars.slice(0, cut).join('').trim());
      rest = chars.slice(cut).join('').trim();
    }
  }
  const merged: string[] = [];
  for (const chunk of out.filter(Boolean)) {
    const last = merged[merged.length - 1];
    if (last && Array.from(last + ' ' + chunk).length <= limit) merged[merged.length - 1] = last + ' ' + chunk;
    else merged.push(chunk);
  }
  if (merged.length > maxRequests) clipped = true;
  const kept = merged.slice(0, maxRequests);
  if (clipped && kept.length) {
    const tail = ' Réponse abrégée.';
    const last = Array.from(kept[kept.length - 1]);
    const room = limit - Array.from(tail).length;
    kept[kept.length - 1] = last.length > room ? last.slice(0, Math.max(MIN_REQUEST_CHARS, room)).join('').trim() + tail.trimEnd() : last.join('') + tail;
  }
  return { chunks: kept, truncated: clipped };
}

export function speechChunks(text: string, limit = SPEECH_MAX_CHARS, maxRequests = SPEECH_MAX_REQUESTS): string[] {
  return speechChunkResult(text, limit, maxRequests).chunks;
}

/** Language of an Agent reply, from explicit code or conservative French detection. */
export function detectReplyLanguage(raw: unknown): SpeechLanguage | null {
  const text = speechText(raw);
  const arabic = (text.match(/[\u0600-\u06FF]/g) || []).length;
  const latin = (text.match(/[A-Za-zÀ-ÿ]/g) || []).length;
  if (arabic > 0 && arabic >= latin * 0.2) return arabic > 2 ? 'ar' : null;
  if (latin < 3) return null;
  const french = (text.match(/(?:[éèêëàâîïôûùçœ]|\b(?:le|la|les|des|une|vous|nous|est|sont|pour|avec|dans|sur|pas|votre|votre)\b)/gi) || []).length;
  const english = (text.match(/\b(?:the|and|you|your|with|this|that|is|are|for|from|have)\b/gi) || []).length;
  if (french >= 3 && french > english) return null;
  return english >= 2 && english > french ? 'en' : null;
}

export type SpeechResult =
  | { ok: true; audio: string; mime: 'audio/wav'; chunks: number; chars: number }
  | { ok: false; status: 429 | 502; code: 'SPEECH_RATE_LIMITED' | 'SPEECH_UNAVAILABLE' };

/** One bounded provider call per chunk; never forwards caller text as a URL or header. */
export async function synthesizeSpeech(opts: {
  apiKey: string; model: SpeechModel; voice: string; chunks: string[]; fetchImpl?: typeof fetch;
}): Promise<SpeechResult> {
  const fetchImpl = opts.fetchImpl || fetch;
  const parts: Uint8Array[] = [];
  let chars = 0;
  for (const chunk of opts.chunks) {
    chars += Array.from(chunk).length;
    let response: Response;
    try {
      response = await fetchImpl('https://api.groq.com/openai/v1/audio/speech', {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(12000),
        headers: { Authorization: `Bearer ${opts.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: opts.model.id, input: chunk, voice: opts.voice, response_format: 'wav' }),
      });
    } catch { return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' }; }
    if (response.status === 429) return { ok: false, status: 429, code: 'SPEECH_RATE_LIMITED' };
    if (!response.ok || !response.body) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
    const type = response.headers.get('content-type') || '';
    if (!/audio|octet-stream/i.test(type)) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
    let buffer: Uint8Array;
    try { buffer = new Uint8Array(await response.arrayBuffer()); }
    catch { return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' }; }
    if (buffer.length < 64 || buffer.length > 2_000_000) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
    parts.push(buffer);
  }
  const audio = joinSpeechWav(parts);
  if (!audio) return { ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' };
  return { ok: true, audio, mime: 'audio/wav', chunks: parts.length, chars };
}
