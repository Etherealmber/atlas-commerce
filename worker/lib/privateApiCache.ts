import type { MiddlewareHandler } from 'hono';

/** Shared intermediaries and browser caches must not retain authenticated API
 * data. This does not replace authorization or validate application caches. */
export const privateApiCacheHeaders: MiddlewareHandler = async (c, next) => {
  try { await next(); } finally {
    if (c.req.header('Authorization') || c.req.header('Cookie') || c.req.header('X-Api-Key')) {
      c.res.headers.set('Cache-Control', 'private, no-store');
      c.res.headers.set('CDN-Cache-Control', 'no-store');
      c.res.headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
      const vary = c.res.headers.get('Vary') || '';
      if (vary.trim() !== '*') {
        const entries = vary.split(',').map(v => v.trim()).filter(Boolean);
        for (const h of ['Authorization', 'Cookie', 'X-Api-Key']) if (!entries.some(v => v.toLowerCase() === h.toLowerCase())) entries.push(h);
        c.res.headers.set('Vary', entries.join(', '));
      }
    }
  }
};
