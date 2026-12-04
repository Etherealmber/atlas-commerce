/**
 * Optional self-hosted French speech project (Piper), used only when Workers AI
 * is unavailable and SPEECH_SELFHOST_URL is configured. Reached only from the
 * Worker: the browser never learns its address or token.
 */
export const FRENCH_VOICES = ['fr_FR-siwis-medium', 'fr_FR-upmc-medium', 'fr_FR-tom-medium'] as const;
export const FRENCH_MAX_CHARS = 400;
const FRENCH_MAX_CHUNKS = 4;

export function selfHostedSpeechUrl(env: any): string | null {
  const raw = String(env?.SPEECH_SELFHOST_URL || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    return url.toString();
  } catch { return null; }
}

export function hostedSpeechToken(env: any): string {
  return String(env?.SPEECH_SELFHOST_TOKEN || '').trim();
}

export function normalizeFrenchVoice(raw: unknown): string {
  return (FRENCH_VOICES as readonly string[]).includes(String(raw || '')) ? String(raw) : FRENCH_VOICES[0];
}

/** Bounded French chunks: the external service is a cost and abuse boundary too. */
export function selfHostedSpeechChunks(cleanText: string): string[] {
  const text = String(cleanText || '').trim();
  if (!text) return [];
  const chars = Array.from(text);
  const budget = FRENCH_MAX_CHARS * FRENCH_MAX_CHUNKS;
  const source = chars.length > budget ? chars.slice(0, budget).join('') : text;
  const sentences = source.split(/(?<=[.!?…])\s+/u);
  const out: string[] = [];
  for (const sentence of sentences) {
    const piece = Array.from(sentence.trim());
    if (!piece.length) continue;
    if (piece.length <= FRENCH_MAX_CHARS) { out.push(piece.join('')); continue; }
    for (let i = 0; i < piece.length && out.length < FRENCH_MAX_CHUNKS; i += FRENCH_MAX_CHARS) out.push(piece.slice(i, i + FRENCH_MAX_CHARS).join(''));
  }
  return out.slice(0, FRENCH_MAX_CHUNKS);
}
