import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { registerCategoriesUnitsRoutes } from '../routes/categoriesUnits';

let role = 'admin';
vi.mock('../lib/authHelpers', () => ({ sessionUserFromHeader: () => ({ username: 'translator-test', role }) }));
const app = new Hono<any>();
registerCategoriesUnitsRoutes(app, { ensureCategoriesTable: async () => {}, ensureUnitsTable: async () => {}, checkConfirmPassword: async () => ({ ok: true }) });
const call = (body: unknown, env: Record<string, any> = {}) => app.request('/api/catalog/translate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env);
const good = (translatedText: string) => Response.json({ responseStatus: 200, responseData: { translatedText } });
afterEach(() => { vi.unstubAllGlobals(); role = 'admin'; });
describe('MyMemory catalog translation', () => {
  it.each([['fr', 'en'], ['en', 'ar'], ['ar', 'fr']])('translates one target from %s to %s without credentials', async (language, target) => {
    const fetchMock = vi.fn(async (_url: string) => good('translated'));
    vi.stubGlobal('fetch', fetchMock);
    const response = await call({ language, target, name: 'l’art' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { target, name: 'translated' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe('https://api.mymemory.translated.net/get');
    expect(url.searchParams.get('q')).toBe('l’art');
    expect(url.searchParams.get('langpair')).toBe(`${language}|${target}`);
    expect(url.searchParams.has('de')).toBe(false);
  });
  it('optionally supplies the configured contact email for the larger free quota', async () => {
    const fetchMock = vi.fn(async (_url: string) => good('art')); vi.stubGlobal('fetch', fetchMock);
    await call({ language: 'fr', target: 'en', name: 'art' }, { MYMEMORY_CONTACT_EMAIL: 'contact@example.test' });
    expect(new URL(String(fetchMock.mock.calls[0][0])).searchParams.get('de')).toBe('contact@example.test');
  });
  it('rejects forbidden roles and invalid input without contacting the provider', async () => {
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    role = 'user'; expect((await call({ language: 'fr', target: 'en', name: 'art' })).status).toBe(403);
    role = 'admin'; expect((await call({ language: 'de', target: 'en', name: 'art' })).status).toBe(400);
    expect((await call({ language: 'fr', target: 'fr', name: 'art' })).status).toBe(400);
    expect((await call({ language: 'fr', target: 'en', name: 'x'.repeat(81) })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('returns the source name as HTTP 200 when provider quota or errors prevent translation', async () => {
    const fallback = { success: true, data: { target: 'en', name: 'art', provider: 'source', fallback: true } };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ quotaFinished: true, responseStatus: 200, responseData: { translatedText: 'QUOTA' } })));
    let response = await call({ language: 'fr', target: 'en', name: 'art' });
    expect(response.status).toBe(200); expect(await response.json()).toEqual(fallback);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ responseStatus: '429', responseData: { translatedText: 'quota' } })));
    response = await call({ language: 'fr', target: 'en', name: 'art' }); expect(response.status).toBe(200); expect(await response.json()).toEqual(fallback);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('failure', { status: 500 })));
    response = await call({ language: 'fr', target: 'en', name: 'art' }); expect(response.status).toBe(200); expect(await response.json()).toEqual(fallback);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ responseStatus: 403, responseData: { translatedText: 'error' } })));
    response = await call({ language: 'fr', target: 'en', name: 'art' }); expect(response.status).toBe(200); expect(await response.json()).toEqual(fallback);
  });
  it('uses the provider for the reported category rather than a hard-coded name', async () => {
    const fetchMock = vi.fn(async () => good('Office supplies')); vi.stubGlobal('fetch', fetchMock);
    const response = await call({ language: 'fr', target: 'en', name: 'Fournitures de bureau' });
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('records a sanitized provider failure reason without labels or credentials', async () => {
    const logger = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('private provider body', { status: 503 })));
    try {
      await call({ language: 'fr', target: 'en', name: 'Private label' });
      expect(logger).toHaveBeenCalledWith('catalog_translation_provider_failed', { provider: 'mymemory', reason: 'http', status: 503 });
      expect(JSON.stringify(logger.mock.calls)).not.toContain('Private label');
      expect(JSON.stringify(logger.mock.calls)).not.toContain('private provider body');
    } finally { logger.mockRestore(); }
  });
  it('uses the configured Google fallback on provider failure without exposing the key in URLs or responses', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('fail', { status: 503 })).mockResolvedValueOnce(Response.json({ data: { translations: [{ translatedText: 'Tiles' }] } }));
    vi.stubGlobal('fetch', fetchMock);
    const response = await call({ language: 'fr', target: 'en', name: 'Carrelage' }, { GOOGLE_TRANSLATE_API_KEY: 'secret-key' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { target: 'en', name: 'Tiles', provider: 'google' } });
    expect(fetchMock.mock.calls[1][0]).toBe('https://translation.googleapis.com/language/translate/v2');
    expect(fetchMock.mock.calls[1][1].headers['X-Goog-Api-Key']).toBe('secret-key');
    expect(JSON.stringify(fetchMock.mock.calls[1][1].body)).not.toContain('secret-key');
  });
  it('returns the exact source text with HTTP 200 when both providers fail', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const response = await call({ language: 'fr', target: 'en', name: 'Carrelage' }, { GOOGLE_TRANSLATE_API_KEY: 'secret-key' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { target: 'en', name: 'Carrelage', provider: 'source', fallback: true } });
  });

  it('keeps the source-text fallback available when D1 is unavailable', async () => {
    const prepare = vi.fn(() => { throw new Error('D1 quota exceeded'); });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const response = await call({ language: 'fr', target: 'en', name: 'Carrelage' }, {
      DB: { prepare }, GOOGLE_TRANSLATE_API_KEY: 'secret-key',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { target: 'en', name: 'Carrelage', provider: 'source', fallback: true } });
    // The source string is authoritative input; translation has no D1 read dependency.
    expect(prepare).not.toHaveBeenCalled();
  });

  it('cancels failed provider response before starting fallback', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel });
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(body, { status: 503 })).mockImplementationOnce(async () => {
      expect(cancel).toHaveBeenCalledOnce();
      return Response.json({ data: { translations: [{ translatedText: 'Tile' }] } });
    });
    vi.stubGlobal('fetch', fetchMock);
    expect((await call({ language: 'fr', target: 'en', name: 'Art' }, { GOOGLE_TRANSLATE_API_KEY: 'test' })).status).toBe(200);
  });

});
