import type { Hono } from 'hono';
import { rateLimit } from '../lib/security';
import { canFloorStock, canMutateBusiness } from '../lib/rbac';
import { sessionUserFromHeader } from '../lib/authHelpers';
import { doCacheGet, doCachePut, hasLiveCache } from '../lib/cache';
import { afterBusinessMutation } from '../lib/delete-coord';

interface CategoriesUnitsRouteDeps {
  ensureCategoriesTable: (db: D1Database) => Promise<void>;
  ensureUnitsTable: (db: D1Database) => Promise<void>;
  checkConfirmPassword: (env: any, db: D1Database, authHeader: string | undefined, body: any) => Promise<any>;
}

const catalogLanguages = ['fr', 'en', 'ar'] as const;
function localizedNames(body: any, existing: any = {}) {
  return catalogLanguages.map(lang => {
    const value = body[`name_${lang}`];
    return value === undefined ? String(existing[`name_${lang}`] || '') : String(value || '').trim();
  });
}
function validLocalizedNames(names: string[]) {
  return names.every(value => value.length <= 80 && !Array.from(value).some(char => char.charCodeAt(0) < 32));
}

async function readBounded(stream: ReadableStream<Uint8Array> | null, max: number): Promise<string> {
  if (!stream) throw new Error('empty');
  const reader = stream.getReader();
  let size = 0; const chunks: Uint8Array[] = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel(); throw new Error('too large'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return new TextDecoder().decode(bytes);
}

export function registerCategoriesUnitsRoutes(app: Hono<any>, deps: CategoriesUnitsRouteDeps): void {
  const { ensureCategoriesTable, ensureUnitsTable, checkConfirmPassword } = deps;

  const gateFloor = (c: any) => {
    const s = sessionUserFromHeader(c.req.header('Authorization'));
    if (!canFloorStock(s.role)) {
      return c.json({ success: false, error: 'Action réservée au personnel autorisé.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return null;
  };
  const gateBiz = (c: any) => {
    const s = sessionUserFromHeader(c.req.header('Authorization'));
    if (!canMutateBusiness(s.role)) {
      return c.json({ success: false, error: 'Suppression réservée (owner / admin / secrétaire).', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return null;
  };

  // The outer API middleware verifies the session. MyMemory receives one label and language pair per request.
  app.post('/api/catalog/translate', async (c) => {
    const denied = gateFloor(c);
    if (denied) return denied;
    c.header('Cache-Control', 'no-store');
    const session = sessionUserFromHeader(c.req.header('Authorization'));
    const limit = await rateLimit(c.env.CACHE, `catalog-translate:${session.username}`, 30, 60);
    if (!limit.ok) {
      c.header('Retry-After', String(limit.retryAfter || 60));
      return c.json({ success: false, code: 'RATE_LIMITED' }, 429);
    }
    // Reject oversized bodies even when Content-Length is missing or inaccurate.
    let body: any;
    try { body = JSON.parse(await readBounded(c.req.raw.body, 1024)); } catch { return c.json({ success: false, code: 'INVALID_INPUT' }, 400); }
    if (!body || typeof body.name !== 'string' || typeof body.language !== 'string' ||
        !catalogLanguages.includes(body.language as typeof catalogLanguages[number]) ||
        typeof body.target !== 'string' || !catalogLanguages.includes(body.target as typeof catalogLanguages[number]) ||
        body.target === body.language || !body.name.trim() || !validLocalizedNames([body.name]) ||
        new TextEncoder().encode(body.name.trim()).length > 500) {
      return c.json({ success: false, code: 'INVALID_INPUT' }, 400);
    }
    const name = body.name.trim();
    const url = new URL('https://api.mymemory.translated.net/get');
    url.searchParams.set('q', name);
    url.searchParams.set('langpair', `${body.language}|${body.target}`);
    if (c.env.MYMEMORY_CONTACT_EMAIL) url.searchParams.set('de', c.env.MYMEMORY_CONTACT_EMAIL);
    const attempt = async (provider: 'mymemory' | 'google'): Promise<string | null> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const response = provider === 'mymemory'
          ? await fetch(url.toString(), { signal: controller.signal })
          : await fetch('https://translation.googleapis.com/language/translate/v2', {
            method: 'POST', signal: controller.signal,
            headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': String(c.env.GOOGLE_TRANSLATE_API_KEY).trim() },
            body: JSON.stringify({ q: name, source: body.language, target: body.target, format: 'text' }),
          });
        if (response.status === 429) { if (response.body) await response.body.cancel().catch(() => {}); console.warn('catalog_translation_provider_failed', { provider, reason: 'quota' }); return null; }
        if (!response.ok || !response.body) { if (response.body) await response.body.cancel().catch(() => {}); console.warn('catalog_translation_provider_failed', { provider, reason: 'http', status: response.status }); return null; }
        const result = JSON.parse(await readBounded(response.body, 32768));
        if (provider === 'mymemory' && (result?.quotaFinished === true || Number(result?.responseStatus) === 429 || /^MYMEMORY WARNING:/i.test(String(result?.responseData?.translatedText || '')))) { console.warn('catalog_translation_provider_failed', { provider, reason: 'quota' }); return null; }
        if (provider === 'mymemory' && Number(result?.responseStatus) !== 200) { console.warn('catalog_translation_provider_failed', { provider, reason: 'provider_status', status: Number(result?.responseStatus) || 0 }); return null; }
        const translated = provider === 'mymemory' ? result?.responseData?.translatedText : result?.data?.translations?.[0]?.translatedText;
        if (typeof translated !== 'string' || !translated.trim() || !validLocalizedNames([translated])) { console.warn('catalog_translation_provider_failed', { provider, reason: 'invalid_response' }); return null; }
        return translated.trim();
      } catch {
        console.warn('catalog_translation_provider_failed', { provider, reason: controller.signal.aborted ? 'timeout' : 'network_or_invalid_response' });
        return null;
      } finally { clearTimeout(timer); }
    };
    const primary = await attempt('mymemory');
    if (primary) return c.json({ success: true, data: { target: body.target, name: primary } });
    if (String(c.env.GOOGLE_TRANSLATE_API_KEY || '').trim()) {
      const fallback = await attempt('google');
      if (fallback) return c.json({ success: true, data: { target: body.target, name: fallback, provider: 'google' } });
    }
    // Translation is an optional suggestion; preserve the source name when providers are unavailable.
    return c.json({ success: true, data: { target: body.target, name, provider: 'source', fallback: true } });
  });

  app.get('/api/categories', async (c) => {
    if (hasLiveCache(c.env)) {
      const hit = await doCacheGet<any[]>(c.env.MOBILE_HUB, c.env.CACHE, 'categories:list', 600);
      if (hit) return c.json({ success: true, data: hit, cached: true });
    }
    await ensureCategoriesTable(c.env.DB);
    const { results } = await c.env.DB.prepare(
      `SELECT * FROM product_categories ORDER BY sort_order ASC, name ASC`,
    ).all();
    const { results: used } = await c.env.DB.prepare(
      `SELECT DISTINCT category as name FROM products WHERE category IS NOT NULL AND TRIM(category) != '' ORDER BY category`,
    ).all();
    const names = new Set((results || []).map((r: any) => String(r.name).toLowerCase()));
    const extra = ((used || []) as any[])
      .filter((u) => u.name && !names.has(String(u.name).toLowerCase()))
      .map((u) => ({ id: null, name: u.name, description: '', sort_order: 999, from_products: true }));
    const data = [...(results || []), ...extra];
    if (hasLiveCache(c.env)) {
      await doCachePut(c.env.MOBILE_HUB, c.env.CACHE, 'categories:list', data, 600);
    }
    return c.json({ success: true, data });
  });

  app.post('/api/categories', async (c) => {
    const denied = gateFloor(c);
    if (denied) return denied;
    await ensureCategoriesTable(c.env.DB);
    const body = await c.req.json().catch(() => ({}));
    const name = String(body.name || '').trim();
    if (!name) return c.json({ success: false, error: 'Nom de catégorie obligatoire' }, 400);
    const names = localizedNames(body);
    if (!validLocalizedNames(names)) return c.json({ success: false, error: 'Nom traduit invalide.' }, 400);
    try {
      const r = await c.env.DB.prepare(
        `INSERT INTO product_categories (name, description, sort_order, name_fr, name_en, name_ar) VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(name, String(body.description || ''), Number(body.sort_order || 0), ...names).run();
      const row = await c.env.DB.prepare(`SELECT * FROM product_categories WHERE id = ?`).bind(r.meta.last_row_id).first();
      await afterBusinessMutation(c.env.CACHE, c.env.MOBILE_HUB);
      return c.json({ success: true, data: row, message: 'Catégorie créée.' }, 201);
    } catch (e: any) {
      if (String(e?.message || e).includes('UNIQUE')) {
        return c.json({ success: false, error: 'Cette catégorie existe déjà.', code: 'DUPLICATE_CATEGORY' }, 409);
      }
      throw e;
    }
  });

  app.put('/api/categories/:id', async (c) => {
    const denied = gateFloor(c);
    if (denied) return denied;
    await ensureCategoriesTable(c.env.DB);
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => ({}));
    const existing = await c.env.DB.prepare(`SELECT * FROM product_categories WHERE id = ?`).bind(id).first() as any;
    if (!existing) return c.json({ success: false, error: 'Catégorie introuvable' }, 404);
    const name = body.name !== undefined ? String(body.name).trim() : existing.name;
    if (!name) return c.json({ success: false, error: 'Nom obligatoire' }, 400);
    const names = localizedNames(body, existing);
    if (!validLocalizedNames(names)) return c.json({ success: false, error: 'Nom traduit invalide.' }, 400);
    const description = body.description !== undefined ? String(body.description) : existing.description;
    const sort_order = body.sort_order !== undefined ? Number(body.sort_order) : existing.sort_order;
    await c.env.DB.prepare(
      `UPDATE product_categories SET name = ?, description = ?, sort_order = ?, name_fr = ?, name_en = ?, name_ar = ? WHERE id = ?`,
    ).bind(name, description, sort_order, ...names, id).run();
    if (name !== existing.name) {
      await c.env.DB.prepare(`UPDATE products SET category = ? WHERE category = ?`).bind(name, existing.name).run();
    }
    const row = await c.env.DB.prepare(`SELECT * FROM product_categories WHERE id = ?`).bind(id).first();
    await afterBusinessMutation(c.env.CACHE, c.env.MOBILE_HUB);
    return c.json({ success: true, data: row, message: 'Catégorie mise à jour.' });
  });

  app.delete('/api/categories/:id', async (c) => {
    const denied = gateBiz(c);
    if (denied) return denied;
    await ensureCategoriesTable(c.env.DB);
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => ({}));
    const pw = await checkConfirmPassword(c.env, c.env.DB, c.req.header('Authorization'), body);
    if (!pw.ok) return c.json({ success: false, error: pw.error, code: pw.code }, pw.status);

    if (id === 'by-name' || id === '0') {
      const name = String(body.name || '').trim();
      if (!name) return c.json({ success: false, error: 'Nom de catégorie obligatoire' }, 400);
      const row = await c.env.DB.prepare(`SELECT * FROM product_categories WHERE LOWER(name) = LOWER(?)`).bind(name).first() as any;
      if (row) {
        await c.env.DB.prepare(`UPDATE products SET category = NULL WHERE category = ? OR LOWER(category) = LOWER(?)`).bind(row.name, row.name).run();
        await c.env.DB.prepare(`DELETE FROM product_categories WHERE id = ?`).bind(row.id).run();
        await afterBusinessMutation(c.env.CACHE, c.env.MOBILE_HUB);
        return c.json({ success: true, message: `Catégorie « ${row.name} » supprimée.` });
      }
      const cleared = await c.env.DB.prepare(
        `UPDATE products SET category = NULL WHERE category = ? OR LOWER(category) = LOWER(?)`,
      ).bind(name, name).run();
      await afterBusinessMutation(c.env.CACHE, c.env.MOBILE_HUB);
      return c.json({
        success: true,
        message: `Libellé « ${name} » retiré des produits.`,
        cleared: cleared.meta?.changes || 0,
      });
    }

    const existing = await c.env.DB.prepare(`SELECT * FROM product_categories WHERE id = ?`).bind(id).first() as any;
    if (!existing) return c.json({ success: false, error: 'Catégorie introuvable' }, 404);
    await c.env.DB.prepare(
      `UPDATE products SET category = NULL WHERE category = ? OR LOWER(category) = LOWER(?)`,
    ).bind(existing.name, existing.name).run();
    await c.env.DB.prepare(`DELETE FROM product_categories WHERE id = ?`).bind(id).run();
    await afterBusinessMutation(c.env.CACHE, c.env.MOBILE_HUB);
    return c.json({ success: true, message: `Catégorie « ${existing.name} » supprimée.` });
  });

  app.get('/api/units', async (c) => {
    if (hasLiveCache(c.env)) {
      const hit = await doCacheGet<any[]>(c.env.MOBILE_HUB, c.env.CACHE, 'units:list', 600);
      if (hit) return c.json({ success: true, data: hit, cached: true });
    }
    await ensureUnitsTable(c.env.DB);
    const { results } = await c.env.DB.prepare(
      `SELECT * FROM product_units ORDER BY sort_order ASC, name ASC`,
    ).all();
    const { results: used } = await c.env.DB.prepare(
      `SELECT DISTINCT unit as name FROM products WHERE unit IS NOT NULL AND TRIM(unit) != '' ORDER BY unit`,
    ).all();
    const names = new Set((results || []).map((r: any) => String(r.name).toLowerCase()));
    const extra = ((used || []) as any[])
      .filter((u) => u.name && !names.has(String(u.name).toLowerCase()))
      .map((u) => ({ id: null, name: u.name, symbol: '', sort_order: 999, from_products: true }));
    const data = [...(results || []), ...extra];
    if (hasLiveCache(c.env)) {
      await doCachePut(c.env.MOBILE_HUB, c.env.CACHE, 'units:list', data, 600);
    }
    return c.json({ success: true, data });
  });

  app.post('/api/units', async (c) => {
    const denied = gateFloor(c);
    if (denied) return denied;
    await ensureUnitsTable(c.env.DB);
    const body = await c.req.json().catch(() => ({}));
    const name = String(body.name || '').trim();
    if (!name) return c.json({ success: false, error: "Nom d'unité obligatoire" }, 400);
    const names = localizedNames(body);
    if (!validLocalizedNames(names)) return c.json({ success: false, error: 'Nom traduit invalide.' }, 400);
    try {
      const r = await c.env.DB.prepare(
        `INSERT INTO product_units (name, symbol, sort_order, name_fr, name_en, name_ar) VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(name, String(body.symbol || ''), Number(body.sort_order || 0), ...names).run();
      const row = await c.env.DB.prepare(`SELECT * FROM product_units WHERE id = ?`).bind(r.meta.last_row_id).first();
      await afterBusinessMutation(c.env.CACHE, c.env.MOBILE_HUB);
      return c.json({ success: true, data: row, message: 'Unité créée.' }, 201);
    } catch (e: any) {
      if (String(e?.message || e).includes('UNIQUE')) {
        return c.json({ success: false, error: 'Cette unité existe déjà.', code: 'DUPLICATE_UNIT' }, 409);
      }
      throw e;
    }
  });

  app.put('/api/units/:id', async (c) => {
    const denied = gateFloor(c);
    if (denied) return denied;
    await ensureUnitsTable(c.env.DB);
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => ({}));
    const existing = await c.env.DB.prepare(`SELECT * FROM product_units WHERE id = ?`).bind(id).first() as any;
    if (!existing) return c.json({ success: false, error: 'Unité introuvable' }, 404);
    const name = body.name !== undefined ? String(body.name).trim() : existing.name;
    if (!name) return c.json({ success: false, error: 'Nom obligatoire' }, 400);
    const names = localizedNames(body, existing);
    if (!validLocalizedNames(names)) return c.json({ success: false, error: 'Nom traduit invalide.' }, 400);
    const symbol = body.symbol !== undefined ? String(body.symbol) : existing.symbol;
    const sort_order = body.sort_order !== undefined ? Number(body.sort_order) : existing.sort_order;
    await c.env.DB.prepare(
      `UPDATE product_units SET name = ?, symbol = ?, sort_order = ?, name_fr = ?, name_en = ?, name_ar = ? WHERE id = ?`,
    ).bind(name, symbol, sort_order, ...names, id).run();
    if (name !== existing.name) {
      await c.env.DB.prepare(`UPDATE products SET unit = ? WHERE unit = ?`).bind(name, existing.name).run();
    }
    const row = await c.env.DB.prepare(`SELECT * FROM product_units WHERE id = ?`).bind(id).first();
    await afterBusinessMutation(c.env.CACHE, c.env.MOBILE_HUB);
    return c.json({ success: true, data: row, message: 'Unité mise à jour.' });
  });

  app.delete('/api/units/:id', async (c) => {
    const denied = gateBiz(c);
    if (denied) return denied;
    await ensureUnitsTable(c.env.DB);
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => ({}));
    const pw = await checkConfirmPassword(c.env, c.env.DB, c.req.header('Authorization'), body);
    if (!pw.ok) return c.json({ success: false, error: pw.error, code: pw.code }, pw.status);

    if (id === 'by-name' || id === '0') {
      const name = String(body.name || '').trim();
      if (!name) return c.json({ success: false, error: "Nom d'unité obligatoire" }, 400);
      const row = await c.env.DB.prepare(`SELECT * FROM product_units WHERE LOWER(name) = LOWER(?)`).bind(name).first() as any;
      if (row) {
        await c.env.DB.prepare(`UPDATE products SET unit = 'unité' WHERE unit = ? OR LOWER(unit) = LOWER(?)`).bind(row.name, row.name).run();
        await c.env.DB.prepare(`DELETE FROM product_units WHERE id = ?`).bind(row.id).run();
        await afterBusinessMutation(c.env.CACHE, c.env.MOBILE_HUB);
        return c.json({ success: true, message: `Unité « ${row.name} » supprimée.` });
      }
      await c.env.DB.prepare(`UPDATE products SET unit = 'unité' WHERE unit = ? OR LOWER(unit) = LOWER(?)`).bind(name, name).run();
      await afterBusinessMutation(c.env.CACHE, c.env.MOBILE_HUB);
      return c.json({ success: true, message: `Libellé unité « ${name} » retiré des produits.` });
    }

    const existing = await c.env.DB.prepare(`SELECT * FROM product_units WHERE id = ?`).bind(id).first() as any;
    if (!existing) return c.json({ success: false, error: 'Unité introuvable' }, 404);
    await c.env.DB.prepare(`UPDATE products SET unit = 'unité' WHERE unit = ? OR LOWER(unit) = LOWER(?)`).bind(existing.name, existing.name).run();
    await c.env.DB.prepare(`DELETE FROM product_units WHERE id = ?`).bind(id).run();
    await afterBusinessMutation(c.env.CACHE, c.env.MOBILE_HUB);
    return c.json({ success: true, message: `Unité « ${existing.name} » supprimée.` });
  });
}
