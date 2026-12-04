// Real Chromium against a synthetic in-memory client harness; no screenshots.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || await chromium.executablePath(), args: [...chromium.args, '--no-sandbox'], headless: true });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.hostname !== '127.0.0.1' || url.port !== '5173' || url.pathname.startsWith('/api/')) void req.abort();
    else void req.continue();
  });
  const base = 'http://127.0.0.1:5173/scripts/agent-functional-browser.html';
  await page.goto(base, { waitUntil: 'networkidle0' });
  await page.waitForSelector('textarea');
  await page.type('textarea', 'Synthetic question');
  await page.$eval('form', el => el.requestSubmit());
  await page.waitForFunction(() => document.body.textContent?.includes('Synthetic streamed answer'));
  await page.waitForFunction(() => window.syntheticAgentLog?.length === 3);
  const log = await page.evaluate(() => window.syntheticAgentLog);
  assert.deepEqual(log, [{ kind: 'put', version: null }, { kind: 'chat' }, { kind: 'put', version: 'opaque:1' }]);
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.body.textContent?.includes('Synthetic streamed answer'));
  await page.type('textarea', 'After restart');
  await page.$eval('form', el => el.requestSubmit());
  await page.waitForFunction(() => window.syntheticAgentLog?.length === 3);
  assert.deepEqual(await page.evaluate(() => window.syntheticAgentLog), [{ kind: 'put', version: 'opaque:2' }, { kind: 'chat' }, { kind: 'put', version: 'opaque:3' }]);
  await page.goto(base + '?conflict=1', { waitUntil: 'networkidle0' });
  await page.waitForSelector('textarea');
  await page.type('textarea', 'Conflict question');
  await page.$eval('form', el => el.requestSubmit());
  await page.waitForFunction(() => document.body.textContent?.includes('CAS conflict'));
  assert.deepEqual(await page.evaluate(() => window.syntheticAgentLog), [{ kind: 'put', version: 'opaque:4' }]);
  await page.evaluate(() => { localStorage.setItem('stock_auth_user', 'another-user'); window.dispatchEvent(new Event('storage')); });
  await page.waitForFunction(() => document.body.textContent?.includes('ancienne conversation est masquée'));
  assert.equal(await page.$('textarea'), null);
  assert.equal(await page.evaluate(() => document.body.textContent?.includes('Synthetic streamed answer')), false);
  await page.goto(base + '?unavailable=1', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.body.textContent?.includes('Stockage de l’Agent indisponible'));
  assert.equal(await page.$('textarea'), null);
  assert.deepEqual(await page.evaluate(() => window.syntheticAgentLog), []);
  console.log('Chromium mobile-web synthetic parent/CAS/chat, restart, conflict, account switch and unavailable-capability checks passed.');
} finally { await browser.close(); }
