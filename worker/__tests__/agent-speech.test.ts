import { describe, expect, it, vi } from 'vitest';
import { wav } from './helpers/speechWav';
import { detectReplyLanguage, normalizeSpeechSettings, SPEECH_MAX_CHARS, speechChunkResult, speechChunks, speechModelFor, synthesizeSpeech } from '../lib/agentSpeech';

describe('Agent speech', () => {
  it('only accepts documented models and voices', () => {
    expect(speechModelFor('fr')).toBeUndefined();
    expect(speechModelFor('en')?.id).toBe('canopylabs/orpheus-v1-english');
    expect(normalizeSpeechSettings('en', 'troy')?.voice).toBe('troy');
    expect(normalizeSpeechSettings('en', 'not-a-voice')?.voice).toBe('autumn');
    expect(normalizeSpeechSettings('ar', 'aisha')).toEqual({ language: 'ar', voice: 'aisha' });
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
  it('reports actual clipping and keeps mixed Unicode requests within the bound', () => {
    const paragraphs = Array.from({ length: 7 }, () => 'a'.repeat(119) + '.').join(' ');
    expect(speechChunkResult(paragraphs).truncated).toBe(true);
    expect(speechChunkResult('Bonjour. Merci.').truncated).toBe(false);
    const chunks = speechChunks('😀'.repeat(110) + ' ' + 'a'.repeat(200));
    for (const chunk of chunks) expect(Array.from(chunk).length).toBeLessThanOrEqual(200);
  });
  it('removes markdown before speaking', () => {
    expect(speechChunks('## Titre\n**Gras** et `code` — [lien](https://example.com)')).toEqual(['Titre. Gras et code — lien']);
  });
  it('keeps markdown content and pauses between list items and table cells', () => {
    const text = '## Résumé\n- **Stock** : 12 unités\n- [Factures](https://example.com) : 3\n\n| Produit | Quantité |\n| --- | --- |\n| Café | 2 |\n\n```txt\nCode produit ABC\n```';
    const spoken = speechChunks(text).join(' ');
    for (const word of ['Résumé', 'Stock', '12 unités', 'Factures', 'Produit', 'Quantité', 'Café', 'Code produit ABC']) expect(spoken).toContain(word);
    expect(spoken).not.toMatch(/https:|\*\*|```|---/);
    expect(spoken).toContain('12 unités.');
  });
  it('detects supported reply languages conservatively', () => {
    expect(detectReplyLanguage('Le stock de votre entrepôt est prêt pour la vente.')).toBe('fr');
    expect(detectReplyLanguage('Bonjour !')).toBe('fr');
    expect(detectReplyLanguage('Hello!')).toBe('en');
    expect(detectReplyLanguage('123')).toBeNull();
    expect(detectReplyLanguage('The stock in your warehouse is ready for sale.')).toBe('en');
    expect(detectReplyLanguage('المخزون جاهز للبيع في المستودع.')).toBe('ar');
  });
  it('sends only bounded documented parameters and stops on provider rate limits', async () => {
    const fetchImpl = vi.fn(async () => new Response(wav() as unknown as BodyInit, { status: 200, headers: { 'content-type': 'audio/wav' } }));
    const result = await synthesizeSpeech({ apiKey: 'secret', model: speechModelFor('en')!, voice: 'autumn', chunks: ['Hello'], fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(result.ok).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.groq.com/openai/v1/audio/speech');
    expect(JSON.parse(String(init.body))).toEqual({ model: 'canopylabs/orpheus-v1-english', input: 'Hello', voice: 'autumn', response_format: 'wav' });
    expect(String((init.headers as any).Authorization)).toBe('Bearer secret');
    const limited = await synthesizeSpeech({ apiKey: 'k', model: speechModelFor('en')!, voice: 'autumn', chunks: ['Hello'], fetchImpl: (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch });
    expect(limited).toEqual({ ok: false, status: 429, code: 'SPEECH_RATE_LIMITED' });
  });
  it('repairs bounded Groq streaming WAV lengths and rejects incomplete frames', async () => {
    const bytes = wav(); const view = new DataView(bytes.buffer);
    view.setUint32(4, 0xffffffff, true); view.setUint32(40, 0xffffffff, true);
    const opts = { apiKey: 'secret', model: speechModelFor('en')!, voice: 'autumn', chunks: ['Hello'], fetchImpl: (async () => new Response(bytes as unknown as BodyInit, { headers: { 'content-type': 'audio/wav' } })) as typeof fetch };
    const result = await synthesizeSpeech(opts);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const binary = atob(result.audio); const out = Uint8Array.from(binary, ch => ch.charCodeAt(0));
      const header = new DataView(out.buffer);
      expect(header.getUint32(4, true)).toBe(out.length - 8);
      expect(header.getUint32(40, true)).toBe(bytes.length - 44);
    }
    const truncated = bytes.subarray(0, bytes.length - 1);
    const bad = await synthesizeSpeech({ ...opts, fetchImpl: (async () => new Response(truncated as unknown as BodyInit, { headers: { 'content-type': 'audio/wav' } })) as typeof fetch });
    expect(bad).toMatchObject({ ok: false, code: 'SPEECH_AUDIO_INVALID' });
  });
  it('distinguishes network, malformed responses and malformed audio without leaking provider details', async () => {
    const opts = { apiKey: 'secret', model: speechModelFor('en')!, voice: 'autumn', chunks: ['Hello'] };
    const failed = await synthesizeSpeech({ ...opts, fetchImpl: (async () => { throw new Error('secret'); }) as typeof fetch });
    expect(failed).toEqual({ ok: false, status: 502, code: 'SPEECH_PROVIDER_NETWORK' });
    const response = await synthesizeSpeech({ ...opts, fetchImpl: (async () => new Response('bad', { headers: { 'content-type': 'application/json' } })) as typeof fetch });
    expect(response).toEqual({ ok: false, status: 502, code: 'SPEECH_PROVIDER_RESPONSE' });
    const audio = await synthesizeSpeech({ ...opts, fetchImpl: (async () => new Response('bad', { headers: { 'content-type': 'audio/wav' } })) as typeof fetch });
    expect(audio).toEqual({ ok: false, status: 502, code: 'SPEECH_AUDIO_INVALID' });
  });

});
