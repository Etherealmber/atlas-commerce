import { describe, expect, it, vi } from 'vitest';
import { frenchSpeechChars, frenchSpeechMode, synthesizeFrench } from '../lib/agentSpeechFrench';
import { wav } from './helpers/speechWav';

describe('Speechify French speech', () => {
  it('makes one bounded French synthesis request with a server-side key', async () => {
    const audio = btoa(String.fromCharCode(...wav()));
    const fetchImpl = vi.fn(async () => Response.json({ audio_data: audio, audio_format: 'wav' }));
    const text = 'Bonjour, le stock est prêt.';
    const result = await synthesizeFrench({ SPEECHIFY_API_KEY: ' secret ' }, text, 'invalid', fetchImpl as typeof fetch);
    expect(result).toMatchObject({ ok: true, audio, chunks: 1, voice: 'isabelle-agent' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.speechify.ai/v1/audio/speech');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer secret' });
    expect(JSON.parse(String(init.body))).toEqual({ input: text, voice_id: 'isabelle-agent', language: 'fr-FR', model: 'simba-3.0', audio_format: 'wav' });
    expect(frenchSpeechChars(text)).toBe(Array.from(text).length);
  });
  it('fails closed without a key, on rate limits, invalid audio, and network errors', async () => {
    expect(frenchSpeechMode({})).toBeNull();
    expect(await synthesizeFrench({}, 'Bonjour', '')).toMatchObject({ ok: false });
    const env = { SPEECHIFY_API_KEY: 'secret' };
    const malformed = new Uint8Array(44); malformed.set(new TextEncoder().encode('RIFF'), 0); malformed.set(new TextEncoder().encode('WAVE'), 8);
    expect(await synthesizeFrench(env, 'Bonjour', '', vi.fn(async () => Response.json({ audio_data: btoa(String.fromCharCode(...malformed)), audio_format: 'wav' })) as typeof fetch)).toMatchObject({ ok: false, code: 'SPEECH_AUDIO_INVALID' });
    expect(await synthesizeFrench(env, 'Bonjour', '', vi.fn(async () => new Response('', { status: 401 })) as typeof fetch)).toMatchObject({ ok: false, code: 'SPEECH_PROVIDER_AUTH' });
    expect(await synthesizeFrench(env, 'Bonjour', '', vi.fn(async () => new Response('', { status: 429 })) as typeof fetch)).toMatchObject({ ok: false, status: 429 });
    expect(await synthesizeFrench(env, 'Bonjour', '', vi.fn(async () => Response.json({ audio_data: 'bad', audio_format: 'wav' })) as typeof fetch)).toMatchObject({ ok: false, status: 502 });
    expect(await synthesizeFrench(env, 'Bonjour', '', vi.fn(async () => { throw new Error('offline'); }) as typeof fetch)).toMatchObject({ ok: false, status: 502 });
  });
  it('truncates long replies within a single request', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ audio_data: btoa(String.fromCharCode(...wav())), audio_format: 'wav' }));
    const text = 'bonjour '.repeat(300);
    expect(await synthesizeFrench({ SPEECHIFY_API_KEY: 'secret' }, text, '', fetchImpl as typeof fetch)).toMatchObject({ ok: true, chunks: 1, truncated: true });
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(Array.from(body.input).length).toBeLessThanOrEqual(1200);
    expect(frenchSpeechChars(text)).toBe(Array.from(body.input).length);
  });
});

it('classifies body-read errors separately from invalid provider JSON', async () => {
  const env = { SPEECHIFY_API_KEY: 'secret' };
  const nullPayload = await synthesizeFrench(env, 'Bonjour', '', (async () => new Response('null', { status: 200 })) as typeof fetch);
  expect(nullPayload).toMatchObject({ ok: false, code: 'SPEECH_PROVIDER_RESPONSE' });
  const badJson = await synthesizeFrench(env, 'Bonjour', '', (async () => new Response('not json', { status: 200 })) as typeof fetch);
  expect(badJson).toMatchObject({ ok: false, code: 'SPEECH_PROVIDER_RESPONSE' });
  const stream = new ReadableStream({ start(controller) { controller.error(new Error('disconnected')); } });
  const failed = await synthesizeFrench(env, 'Bonjour', '', (async () => new Response(stream, { status: 200 })) as typeof fetch);
  expect(failed).toMatchObject({ ok: false, code: 'SPEECH_PROVIDER_NETWORK' });
});
