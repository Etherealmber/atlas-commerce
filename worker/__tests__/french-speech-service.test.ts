import { describe, expect, it } from 'vitest';
// Standalone service (plain ESM, outside the Worker bundle); typed by server.d.mts.
import { authorized, signR2Get } from '../../services/french-speech/server.mjs';
import { FRENCH_MAX_CHARS, normalizeFrenchVoice, selfHostedSpeechChunks, selfHostedSpeechUrl } from '../lib/agentSpeechSelfHosted';

describe('self-hosted French speech', () => {
  it('only relays an http(s) endpoint without embedded credentials', () => {
    expect(selfHostedSpeechUrl({ SPEECH_SELFHOST_URL: 'https://speech.example.com/synthesize' })).toBe('https://speech.example.com/synthesize');
    expect(selfHostedSpeechUrl({ SPEECH_SELFHOST_URL: 'https://user:pass@speech.example.com/synthesize' })).toBeNull();
    expect(selfHostedSpeechUrl({ SPEECH_SELFHOST_URL: 'file:///etc/passwd' })).toBeNull();
    expect(selfHostedSpeechUrl({})).toBeNull();
  });
  it('allowlists French voices and bounds chunks', () => {
    expect(normalizeFrenchVoice('fr_FR-upmc-medium')).toBe('fr_FR-upmc-medium');
    expect(normalizeFrenchVoice('../../etc/passwd')).toBe('fr_FR-siwis-medium');
    const chunks = selfHostedSpeechChunks('Bonjour. '.repeat(900));
    expect(chunks.length).toBeLessThanOrEqual(4);
    for (const chunk of chunks) expect(Array.from(chunk).length).toBeLessThanOrEqual(FRENCH_MAX_CHARS);
  });
});

describe('French speech service', () => {
  const token = 'a'.repeat(32);
  it('accepts only its own bearer token', () => {
    process.env.SPEECH_SERVICE_TOKEN = token;
    expect(authorized(undefined)).toBe(false);
    expect(authorized('Bearer wrong-token')).toBe(false);
    expect(authorized('Basic abc')).toBe(false);
  });
  it('signs R2 reads without exposing the secret or bucket credentials', () => {
    const signed = signR2Get({ account: 'acct', bucket: 'voices', key: 'french-speech/fr_FR-siwis-medium.onnx', accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret-value', date: new Date('2026-12-01T10:00:00Z') });
    expect(signed.url).toBe('https://acct.r2.cloudflarestorage.com/voices/french-speech/fr_FR-siwis-medium.onnx');
    expect(signed.url).not.toContain('secret-value');
    expect(signed.headers.Authorization).toContain('Credential=AKIAEXAMPLE/20261201/auto/s3/aws4_request');
    expect(signed.headers.Authorization).toMatch(/Signature=[0-9a-f]{64}$/);
    expect(signed.headers['x-amz-date']).toBe('20261201T100000Z');
  });
});
