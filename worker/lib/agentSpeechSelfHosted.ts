import { speechChunkResult, speechText } from './agentSpeech';

/** This image ships only the French SIWIS model. */
export const FRENCH_VOICES = ['fr_FR-siwis-medium'] as const;
export const FRENCH_MAX_CHARS = 200;
export function normalizeFrenchVoice(_raw: unknown): string { return FRENCH_VOICES[0]; }
export function selfHostedSpeechResult(text: string) {
  return speechChunkResult(speechText(text), FRENCH_MAX_CHARS, 6);
}
export function selfHostedSpeechChunks(text: string): string[] { return selfHostedSpeechResult(text).chunks; }
