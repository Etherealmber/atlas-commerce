#!/usr/bin/env node
/**
 * Atlas French speech — a separate, self-hosted service for Agent replies.
 *
 * The Atlas Worker is a client; the browser never reaches this service. French
 * voice files (Piper .onnx + .onnx.json) can live in R2 and are pulled here on
 * demand, so the host only keeps what it has used recently.
 *
 * Required:
 *   SPEECH_SERVICE_TOKEN   shared secret, must equal the Worker secret
 *   PIPER_MODEL_DIR        writable cache directory (default /data/voices)
 *   R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET
 * Optional:
 *   PORT (8080), R2_PREFIX (french-speech/), SPEECH_MAX_REQUESTS_PER_MIN (12)
 *
 * Piper is not vendored: the host must provide `piper` on PATH (Docker image
 * below installs it). Each voice has its own licence — review its MODEL_CARD.
 */
import { createServer } from 'node:http';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const PORT = Number(process.env.PORT || 8080);
const TOKEN = String(process.env.SPEECH_SERVICE_TOKEN || '');
const MODEL_DIR = String(process.env.PIPER_MODEL_DIR || '/data/voices');
const PREFIX = String(process.env.R2_PREFIX || 'french-speech/').replace(/^\/+|\/+$/g, '') + '/';
const VOICES = new Set(['fr_FR-siwis-medium', 'fr_FR-upmc-medium', 'fr_FR-tom-medium']);
const MAX_CHARS = 400;
const MAX_BODY = 4096;
const RATE_PER_MIN = Number(process.env.SPEECH_MAX_REQUESTS_PER_MIN || 12);

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain && (!TOKEN || TOKEN.length < 24)) {
  console.error('SPEECH_SERVICE_TOKEN must be set to at least 24 characters.');
  process.exit(1);
}

/* ── bounded per-client rate limit (this service is internal) ── */
const buckets = new Map();
export function allowed(key) {
  const minute = Math.floor(Date.now() / 60000);
  const current = buckets.get(key);
  if (!current || current.minute !== minute) { buckets.set(key, { minute, count: 1 }); return true; }
  if (current.count >= RATE_PER_MIN) return false;
  current.count += 1;
  return true;
}
setInterval(() => { const minute = Math.floor(Date.now() / 60000); for (const [k, v] of buckets) if (v.minute !== minute) buckets.delete(k); }, 60000).unref();

/* ── constant-time token check ── */
const expected = Buffer.from(createHmac('sha256', TOKEN).update('atlas-french-speech').digest('hex'));
export function authorized(header) {
  if (!TOKEN || TOKEN.length < 24) return false;
  const raw = String(header || '');
  if (!raw.startsWith('Bearer ')) return false;
  const given = Buffer.from(createHmac('sha256', TOKEN).update(raw.slice(7).trim()).digest('hex'));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/* ── R2 voice files on demand, pinned to an allowlist ── */
const r2Ready = () => Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET);
const voiceFile = (voice, ext) => join(MODEL_DIR, `${voice}${ext}`);

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value).digest();

/** AWS Signature V4 for the R2 S3 API — no AWS SDK, no credentials in URLs. */
export function signR2Get({ account, bucket, key, accessKeyId, secretAccessKey, date = new Date() }) {
  const amzDate = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const host = `${account}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const payloadHash = sha256Hex('');
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = ['GET', canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${day}/auto/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), 'auto'), 's3'), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
  return {
    url: `https://${host}${canonicalUri}`,
    headers: {
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

async function fetchFromR2(key) {
  const signed = signR2Get({
    account: process.env.R2_ACCOUNT_ID,
    bucket: String(process.env.R2_BUCKET),
    key,
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  });
  const response = await fetch(signed.url, { headers: signed.headers, signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`R2 ${response.status}`);
  const data = new Uint8Array(await response.arrayBuffer());
  if (!data.length || data.length > 200_000_000) throw new Error('Voice file rejected');
  return data;
}

async function ensureVoice(voice) {
  await mkdir(MODEL_DIR, { recursive: true });
  for (const ext of ['.onnx', '.onnx.json']) {
    const path = voiceFile(voice, ext);
    try { if ((await stat(path)).size > 0) continue; } catch { /* download */ }
    if (!r2Ready()) throw new Error('Voice not cached and R2 is not configured');
    await writeFile(path, await fetchFromR2(`${PREFIX}${voice}${ext}`));
  }
  return voiceFile(voice, '.onnx');
}

/* ── synthesis ── */
function synthesize(voice, text) {
  return new Promise((resolve, reject) => {
    const child = spawn('piper', ['--model', voiceFile(voice, '.onnx'), '--output_file', '-', '--length_scale', '1'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = []; let size = 0; let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('timeout')); }, 20000);
    child.stdout.on('data', (data) => { size += data.length; if (size > 4_000_000) { child.kill('SIGKILL'); return; } chunks.push(data); });
    child.stderr.on('data', (data) => { if (stderr.length < 400) stderr += data.toString(); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 || !chunks.length) return reject(new Error(stderr.slice(0, 200) || `piper exited ${code}`));
      resolve(Buffer.concat(chunks));
    });
    child.stdin.end(`${text}\n`);
  });
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

export function createSpeechServer() {
return createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true });
  if (req.method !== 'POST' || req.url !== '/synthesize') return send(res, 404, { error: 'not_found' });
  if (!authorized(req.headers.authorization)) return send(res, 401, { error: 'unauthorized' });
  if (!allowed(String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown'))) return send(res, 429, { error: 'rate_limited' }, { 'Retry-After': '30' });
  let body = '';
  for await (const part of req) { body += part; if (body.length > MAX_BODY) return send(res, 413, { error: 'too_large' }); }
  let input;
  try { input = JSON.parse(body); } catch { return send(res, 400, { error: 'invalid_json' }); }
  const text = String(input?.text ?? '').trim();
  const voice = String(input?.voice ?? 'fr_FR-siwis-medium');
  if (!text || Array.from(text).length > MAX_CHARS || !VOICES.has(voice) || input?.language !== 'fr') return send(res, 400, { error: 'invalid_input' });
  try {
    const model = await ensureVoice(voice);
    const audio = await synthesize(model, text);
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'Content-Length': String(audio.length) });
    res.end(audio);
  } catch {
    // Never reflect paths, provider bodies or stderr to the caller.
    send(res, 502, { error: 'synthesis_failed' });
  }
});
}

if (isMain) createSpeechServer().listen(PORT, '0.0.0.0', () => console.log(`french-speech listening on ${PORT}`));
