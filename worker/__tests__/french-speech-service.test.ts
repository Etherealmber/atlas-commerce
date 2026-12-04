import { describe, expect, it, vi } from 'vitest';
import { FRENCH_MAX_CHARS, normalizeFrenchVoice, selfHostedSpeechChunks } from '../lib/agentSpeechSelfHosted';
import { frenchSpeechMode, synthesizeFrench } from '../lib/agentSpeechFrench';
import { joinSpeechWav } from '../lib/speechWav';
import { FrenchSpeechContainer } from '../durable/FrenchSpeechContainer';

import { wav } from './helpers/speechWav';

describe('private Piper speech', () => {
  it('bounds chunks and accepts only the packaged voice', () => {
    expect(normalizeFrenchVoice('../../etc/passwd')).toBe('fr_FR-siwis-medium');
    const chunks = selfHostedSpeechChunks('Bonjour. '.repeat(900));
    expect(chunks.length).toBeLessThanOrEqual(6);
    for (const chunk of chunks) expect(Array.from(chunk).length).toBeLessThanOrEqual(FRENCH_MAX_CHARS);
  });
  it('joins complete PCM WAVs and rejects incompatible or malformed audio', () => {
    const joined = Buffer.from(joinSpeechWav([wav(), wav()])!, 'base64');
    expect(joined.toString('ascii', 0, 4)).toBe('RIFF');
    expect(joined.readUInt32LE(40)).toBe(160);
    expect(joined.length).toBe(204);
    expect(joinSpeechWav([wav(), wav(80, 44100)])).toBeNull();
    expect(joinSpeechWav([new Uint8Array(200)])).toBeNull();
  });
  it('uses only the private namespace with no authentication secret', async () => {
    const fetch = vi.fn(async () => new Response(wav() as unknown as BodyInit, { headers: { 'content-type': 'audio/wav' } }));
    const env = { FRENCH_SPEECH: { idFromName: vi.fn(() => 'id'), get: vi.fn(() => ({ fetch })) } };
    expect(frenchSpeechMode(env)).toBe('selfhosted');
    expect(frenchSpeechMode({ AI: { run: vi.fn() }, SPEECH_SELFHOST_URL: 'https://example.com' })).toBeNull();
    expect(await synthesizeFrench(env, 'Le stock est prêt.', 'invalid')).toMatchObject({ ok: true, mime: 'audio/wav', voice: 'fr_FR-siwis-medium' });
    const [url, options] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://french-speech.internal/synthesize');
    expect(options.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(options.body))).toEqual({ text: 'Le stock est prêt.', voice: 'fr_FR-siwis-medium', language: 'fr' });
    expect(await synthesizeFrench({}, 'Bonjour', 'invalid')).toMatchObject({ ok: false });
  });
  it('starts a single private container without internet and only forwards synthesis', async () => {
    const port = { fetch: vi.fn(async (request: any) => new Response(String(request).includes('health') ? 'ok' : wav() as unknown as BodyInit)) };
    const container = { running: false, start: vi.fn(), setInactivityTimeout: vi.fn(async () => {}), getTcpPort: vi.fn(() => port), monitor: vi.fn(() => new Promise<void>(() => {})) };
    const state = { container, waitUntil: vi.fn(), blockConcurrencyWhile: vi.fn() } as unknown as DurableObjectState;
    const obj = new FrenchSpeechContainer(state);
    expect((await obj.fetch(new Request('https://private/not-a-route'))).status).toBe(404);
    const response = await obj.fetch(new Request('https://private/synthesize', { method: 'POST', body: '{}' }));
    expect(response.status).toBe(200);
    expect(container.start).toHaveBeenCalledWith({ enableInternet: false });
    expect(container.setInactivityTimeout).toHaveBeenCalledWith(60_000);
  });
});
