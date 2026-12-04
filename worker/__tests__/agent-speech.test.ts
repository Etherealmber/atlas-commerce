import { describe, expect, it, vi } from 'vitest';
import { detectReplyLanguage, normalizeSpeechSettings, SPEECH_MAX_CHARS, speechChunks, speechModelFor, synthesizeSpeech } from '../lib/agentSpeech';

describe('Agent speech', () => {
  it('only accepts documented models and voices', () => {
    expect(speechModelFor('fr')).toBeUndefined();
    expect(speechModelFor('en')?.id).toBe('canopylabs/orpheus-v1-english');
    expect(normalizeSpeechSettings('en', 'troy')?.voice).toBe('troy');
    expect(normalizeSpeechSettings('en', 'not-a-voice')?.voice).toBe('autumn');
    expect(normalizeSpeechSettings('ar', 'reem')).toEqual({ language: 'ar', voice: 'reem' });
    expect(normalizeSpeechSettings('fr', 'siwis')).toBeUndefined();
  });
  it('keeps every request within 200 characters and bounds long replies', () => {
    const reply = 'Bonjour. '.repeat(400) + 'Le stock est prêt.';
    const chunks = speechChunks(reply);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.length).toBeLessThanOrEqual(6);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(SPEECH_MAX_CHARS);
    expect(chunks[chunks.length - 1]).toContain('Réponse abrégée');
  });
  it('removes markdown before speaking', () => {
    expect(speechChunks('## Titre\n**Gras** et `code` — [lien](https://example.com)')).toEqual(['Titre Gras et code — lien']);
  });
  it('never labels French text as a supported speech language', () => {
    expect(detectReplyLanguage('Le stock de votre entrepôt est prêt pour la vente.')).toBeNull();
    expect(detectReplyLanguage('The stock in your warehouse is ready for sale.')).toBe('en');
    expect(detectReplyLanguage('المخزون جاهز للبيع في المستودع.')).toBe('ar');
  });
  it('sends only bounded documented parameters and stops on provider rate limits', async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array(200), { status: 200, headers: { 'content-type': 'audio/wav' } }));
    const result = await synthesizeSpeech({ apiKey: 'secret', model: speechModelFor('en')!, voice: 'autumn', chunks: ['Hello'], fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(result.ok).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.groq.com/openai/v1/audio/speech');
    expect(JSON.parse(String(init.body))).toEqual({ model: 'canopylabs/orpheus-v1-english', input: 'Hello', voice: 'autumn', response_format: 'wav' });
    expect(String((init.headers as any).Authorization)).toBe('Bearer secret');
    const limited = await synthesizeSpeech({ apiKey: 'k', model: speechModelFor('en')!, voice: 'autumn', chunks: ['Hello'], fetchImpl: (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch });
    expect(limited).toEqual({ ok: false, status: 429, code: 'SPEECH_RATE_LIMITED' });
  });
});

describe('French speech binding', () => {
  it('uses Workers AI automatically and validates its bounded output', async () => {
    const { frenchSpeechMode, resolveFrenchVoice, synthesizeFrench } = await import('../lib/agentSpeechFrench');
    const audio = Buffer.from(new Uint8Array(120).fill(7)).toString('base64');
    const calls: any[] = [];
    const env = { AI: { run: async (model: string, input: any) => { calls.push({ model, input }); return { audio }; } } };
    expect(frenchSpeechMode(env)).toBe('ai');
    expect(resolveFrenchVoice(env, 'fr_FR-siwis-medium')).toBe('fr-FR-melotts');
    const spoken = await synthesizeFrench(env, 'Le stock est prêt.', 'fr-FR-melotts');
    expect(spoken).toMatchObject({ ok: true, mime: 'audio/mpeg' });
    expect(calls[0]).toEqual({ model: '@cf/myshell-ai/melotts', input: { prompt: 'Le stock est prêt.', lang: 'fr' } });
    const empty = await synthesizeFrench({ AI: { run: async () => ({ audio: '' }) } }, 'Bonjour.', 'fr-FR-melotts');
    expect(empty).toEqual({ ok: false, status: 502, code: 'SPEECH_UNAVAILABLE' });
  });
  it('treats a configured but unusable binding as unavailable and falls back only to self-hosting', async () => {
    const { frenchSpeechMode } = await import('../lib/agentSpeechFrench');
    expect(frenchSpeechMode({ AI: {} })).toBeNull();
    expect(frenchSpeechMode({ SPEECH_SELFHOST_URL: 'https://speech.example.com/synthesize' })).toBe('selfhosted');
    expect(frenchSpeechMode({})).toBeNull();
  });
});
