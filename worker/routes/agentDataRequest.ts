import type { Hono } from 'hono';
import type { Env } from '../env';
import { schemaOnceForDb } from '../lib/schema';

type Mail = (env: Env, options: { to: string; from: string; subject: string; text: string; html: string }) => Promise<boolean>;
type Deps = { authFailReason: (header: string | undefined, env: Env, db: D1Database, ip: string, fp?: string) => Promise<string>; sessionUserFromHeader: (header: string | undefined) => any; clientIp: (c: any) => string; userMail: (db: D1Database, user: string) => Promise<string | null>; sendOtpMail: Mail };
const hex = (buf: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(buf)).map(x => x.toString(16).padStart(2, '0')).join('');
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const digest = async (value: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
async function codeHash(secret: string, user: string, code: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`agent-export-email\0${user}\0${code}`)));
}
async function schema(db: D1Database) {
  await schemaOnceForDb(db, 'agent_export_requests_v1', async () => {
    await db.prepare(`CREATE TABLE IF NOT EXISTS agent_export_email_codes (username TEXT PRIMARY KEY, email TEXT NOT NULL, code_hash TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, issued INTEGER NOT NULL)`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS agent_export_links (token_hash TEXT PRIMARY KEY, username TEXT NOT NULL, expires INTEGER NOT NULL)`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS agent_export_rate (bucket TEXT PRIMARY KEY, start INTEGER NOT NULL, count INTEGER NOT NULL)`).run();
  });
}
async function limit(db: D1Database, bucket: string, max: number, now: number): Promise<boolean> {
  const row = await db.prepare(`INSERT INTO agent_export_rate(bucket,start,count) VALUES(?,?,1)
    ON CONFLICT(bucket) DO UPDATE SET start=CASE WHEN start <= ? THEN excluded.start ELSE start END, count=CASE WHEN start <= ? THEN 1 ELSE count+1 END
    WHERE start <= ? OR count < ? RETURNING count`).bind(bucket, now, now - 3600, now - 3600, now - 3600, max).first();
  return !!row;
}
function address(raw: unknown): string {
  const v = typeof raw === 'string' ? raw.trim() : '';
  return v.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v) ? v : '';
}
function origin(env: Env): string {
  const value = String(env.AGENT_EXPORT_PUBLIC_ORIGIN || '');
  let url: URL; try { url = new URL(value); } catch { throw new Error('config'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('config');
  return url.origin;
}

export function registerAgentDataRequestRoutes(app: Hono<any>, deps: Deps): void {
  const authenticated = async (c: any): Promise<string | null> => {
    const header = c.req.header('Authorization');
    if (await deps.authFailReason(header, c.env, c.env.DB, deps.clientIp(c), c.req.header('X-Device-Fingerprint') || '') !== 'ok') return null;
    const username = String(deps.sessionUserFromHeader(header)?.username || '').trim().toLowerCase();
    return username || null;
  };
  app.post('/api/agent/data-request/email', async c => {
    c.header('Cache-Control', 'no-store');
    const username = await authenticated(c); if (!username) return c.json({ success:false, code:'UNAUTHORIZED' }, 401);
    try {
      const secret = String(c.env.JWT_SECRET || ''); if (secret.length < 32) throw new Error('config');
      origin(c.env);
      const data = await c.req.json().catch(() => ({}));
      const existing = address(await deps.userMail(c.env.DB, username));
      const email = existing || address(data.email);
      if (!email) return c.json({success:false,code:'EMAIL_REQUIRED',error:'Indiquez une adresse email valide.'},400);
      await schema(c.env.DB); const now = Math.floor(Date.now()/1000);
      await c.env.DB.prepare('DELETE FROM agent_export_email_codes WHERE expires<=?').bind(now).run();
      await c.env.DB.prepare('DELETE FROM agent_export_rate WHERE start<=?').bind(now-7200).run();
      if (!await limit(c.env.DB, `account:${await codeHash(secret, 'rate-account', username)}`, 5, now) || !await limit(c.env.DB, `ip:${await codeHash(secret, 'rate-ip', deps.clientIp(c))}`, 30, now)) return c.json({success:false,code:'RATE_LIMITED',error:'Trop de demandes. Réessayez plus tard.'},429);
      const bytes = crypto.getRandomValues(new Uint32Array(1));
      // Rejection sampling avoids modulo bias for the eight-digit code.
      while (bytes[0] >= 4_200_000_000) crypto.getRandomValues(bytes);
      const code = String(bytes[0] % 100_000_000).padStart(8, '0');
      const hash = await codeHash(secret, username, code);
      const result = await c.env.DB.prepare(`INSERT INTO agent_export_email_codes(username,email,code_hash,expires,attempts,issued) VALUES(?,?,?,?,0,?)
        ON CONFLICT(username) DO UPDATE SET email=excluded.email,code_hash=excluded.code_hash,expires=excluded.expires,attempts=0,issued=excluded.issued
        WHERE agent_export_email_codes.issued <= ? RETURNING username`).bind(username,email,hash,now+600,now,now-60).first();
      if (!result) return c.json({success:false,code:'RATE_LIMITED',error:'Trop de demandes. Réessayez plus tard.'},429);
      const text = `Votre code Atlas Commerce est ${code}. Il est valable 10 minutes. Saisissez-le uniquement dans votre session Atlas. Si vous n’êtes pas à l’origine de cette demande, ignorez ce message.`;
      const sent = await deps.sendOtpMail(c.env, {to:email,from:c.env.OTP_FROM || c.env.RESEND_FROM || 'security@afmarbre.com',subject:`${code} — Vérification de votre adresse Atlas`,text,html:`<p>Votre code Atlas Commerce est <strong>${code}</strong>.</p><p>Il est valable 10 minutes. Saisissez-le uniquement dans votre session Atlas.</p><p>Si vous n’êtes pas à l’origine de cette demande, ignorez ce message.</p>`});
      if (!sent) { await c.env.DB.prepare('DELETE FROM agent_export_email_codes WHERE username=? AND code_hash=?').bind(username,hash).run(); return c.json({success:false,code:'MAIL_UNAVAILABLE',error:'Envoi indisponible. Réessayez plus tard.'},503); }
      return c.json({success:true,data:{verificationSent:true}});
    } catch { return c.json({success:false,code:'REQUEST_UNAVAILABLE',error:'Service indisponible. Réessayez plus tard.'},503); }
  });
  app.post('/api/agent/data-request/confirm-email', async c => {
    c.header('Cache-Control','no-store'); const username = await authenticated(c); if (!username) return c.json({success:false,code:'UNAUTHORIZED'},401);
    try {
      const secret = String(c.env.JWT_SECRET || ''); if (secret.length < 32) throw new Error('config');
      const base = origin(c.env); await schema(c.env.DB);
      const body = await c.req.json().catch(() => ({})); const code = String(body.code || '');
      if (!/^\d{8}$/.test(code)) return c.json({success:false,code:'INVALID_CODE',error:'Code invalide ou expiré.'},400);
      const now = Math.floor(Date.now()/1000);
      if (!await limit(c.env.DB, `confirm:${await codeHash(secret, 'rate-account', username)}`, 12, now) || !await limit(c.env.DB, `confirm-ip:${await codeHash(secret, 'rate-ip', deps.clientIp(c))}`, 60, now)) return c.json({success:false,code:'RATE_LIMITED',error:'Trop de demandes. Réessayez plus tard.'},429);
      const row = await c.env.DB.prepare('UPDATE agent_export_email_codes SET attempts=attempts+1 WHERE username=? AND expires>? AND attempts<5 RETURNING email,code_hash').bind(username,now).first() as {email:string;code_hash:string}|null;
      if (!row) return c.json({success:false,code:'INVALID_CODE',error:'Code invalide ou expiré.'},400);
      const hash = await codeHash(secret,username,code);
      if (hash !== row.code_hash) return c.json({success:false,code:'INVALID_CODE',error:'Code invalide ou expiré.'},400);
      const consumed = await c.env.DB.prepare('DELETE FROM agent_export_email_codes WHERE username=? AND code_hash=? AND expires>? RETURNING email').bind(username,hash,now).first() as {email:string}|null;
      if (!consumed) return c.json({success:false,code:'INVALID_CODE',error:'Code invalide ou expiré.'},400);
      const token = random(); const tokenHash = await digest(token);
      await c.env.DB.prepare('DELETE FROM agent_export_links WHERE username=? OR expires<=?').bind(username,now).run();
      await c.env.DB.prepare('INSERT INTO agent_export_links(token_hash,username,expires) VALUES(?,?,?)').bind(tokenHash,username,now+3600).run();
      const link = `${base}/settings?tab=agent#agent-export=${token}`;
      const text = `Votre lien Atlas Agent : ${link}\n\nIl est valable une heure et nécessite une connexion au même compte Atlas. L’archive téléchargée n’est pas chiffrée. Ne partagez pas ce lien.`;
      const sent = await deps.sendOtpMail(c.env,{to:consumed.email,from:c.env.OTP_FROM || c.env.RESEND_FROM || 'security@afmarbre.com',subject:'Votre lien de téléchargement Atlas Agent',text,html:`<p>Votre lien Atlas Agent est valable une heure et nécessite une connexion au même compte.</p><p><a href="${link}">Ouvrir le téléchargement</a></p><p>L’archive téléchargée n’est pas chiffrée. Ne partagez pas ce lien.</p>`});
      if (!sent) { await c.env.DB.prepare('DELETE FROM agent_export_links WHERE token_hash=?').bind(tokenHash).run(); return c.json({success:false,code:'MAIL_UNAVAILABLE',error:'Envoi indisponible. Réessayez plus tard.'},503); }
      const active = await c.env.DB.prepare('UPDATE agent_export_links SET expires=? WHERE token_hash=? AND username=? RETURNING username').bind(Math.floor(Date.now()/1000)+3600,tokenHash,username).first();
      if (!active) return c.json({success:false,code:'REQUEST_UNAVAILABLE',error:'Service indisponible. Réessayez plus tard.'},503);
      return c.json({success:true,data:{linkSent:true}});
    } catch { return c.json({success:false,code:'REQUEST_UNAVAILABLE',error:'Service indisponible. Réessayez plus tard.'},503); }
  });
  app.post('/api/agent/data-request/redeem', async c => {
    c.header('Cache-Control','no-store'); const username = await authenticated(c); if (!username) return c.json({success:false,code:'UNAUTHORIZED'},401);
    try {
      const secret = String(c.env.JWT_SECRET || ''); if (secret.length < 32) throw new Error('config');
      await schema(c.env.DB); const body=await c.req.json().catch(()=>({})); const token=String(body.token || '');
      if (!/^[a-f0-9]{64}$/.test(token)) return c.json({success:false,code:'LINK_UNAVAILABLE',error:'Lien invalide, expiré ou déjà utilisé.'},400);
      const now=Math.floor(Date.now()/1000);
      if (!await limit(c.env.DB, `redeem:${await codeHash(secret, 'rate-account', username)}`, 20, now)) return c.json({success:false,code:'RATE_LIMITED',error:'Trop de demandes. Réessayez plus tard.'},429);
      const row=await c.env.DB.prepare('DELETE FROM agent_export_links WHERE token_hash=? AND username=? AND expires>? RETURNING username').bind(await digest(token),username,now).first();
      if (!row) return c.json({success:false,code:'LINK_UNAVAILABLE',error:'Lien invalide, expiré ou déjà utilisé.'},400);
      return c.json({success:true,data:{authorized:true}});
    } catch { return c.json({success:false,code:'REQUEST_UNAVAILABLE',error:'Service indisponible. Réessayez plus tard.'},503); }
  });
}
