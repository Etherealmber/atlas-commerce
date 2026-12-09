import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { expect, it } from 'vitest';

it('serializes admission and closure in a real workerd Durable Object', async () => {
  const bundle = await build({ entryPoints: ['worker/__tests__/fixtures/restore-local-worker.ts'], bundle: true, platform: 'browser', format: 'esm', conditions: ['workerd', 'worker', 'browser'], external: ['node:*'], write: false, logLevel: 'silent' });
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-01-01', compatibilityFlags: ['nodejs_compat'], d1Databases: ['DB'], r2Buckets: ['IMAGES'], durableObjects: { RESTORE_HUB: 'RestoreHub' } }));
  try {
    const post = (path: string, body: object) => mf.dispatchFetch(`https://local.test/write-fence/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const responses = await Promise.all([...Array.from({ length: 24 }, () => post('enter', {})), post('begin', { owner: 'restore-test' })]);
    const admitted: string[] = [];
    for (const r of responses.slice(0, 24)) {
      if (r.status === 200) admitted.push((await r.json() as { permit: string }).permit);
      else expect(r.status).toBe(503);
    }
    expect(responses[24].status).toBe(200);
    expect((await responses[24].json() as { active: number }).active).toBe(admitted.length);
    expect((await post('enter', {})).status).toBe(503);
    if (admitted.length) expect((await post('end', { owner: 'restore-test' })).status).toBe(409);
    const releases = await Promise.all(admitted.map(permit => post('leave', { permit })));
    expect(releases.every(r => r.status === 200)).toBe(true);
    const status = await mf.dispatchFetch('https://local.test/write-fence/status');
    expect(await status.json()).toMatchObject({ closed: true, active: 0 });
    expect((await post('end', { owner: 'restore-test' })).status).toBe(200);
    expect((await post('enter', {})).status).toBe(200);
  } finally { await mf.dispose(); }
}, 60000);

it('survives repeated admission, close and drain races in local workerd', async () => {
  const bundle = await build({ entryPoints: ['worker/__tests__/fixtures/restore-local-worker.ts'], bundle: true, platform: 'browser', format: 'esm', conditions: ['workerd', 'worker', 'browser'], external: ['node:*'], write: false, logLevel: 'silent' });
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-01-01', compatibilityFlags: ['nodejs_compat'], d1Databases: ['DB'], r2Buckets: ['IMAGES'], durableObjects: { RESTORE_HUB: 'RestoreHub' } }));
  try {
    const post = (path: string, body: object) => mf.dispatchFetch(`https://local.test/write-fence/${path}`, { method: 'POST', body: JSON.stringify(body) });
    for (let round = 0; round < 12; round++) {
      const owner = `round-${round}`;
      const commands = Array.from({ length: 16 }, () => () => post('enter', {}));
      commands.splice(round % 16, 0, () => post('begin', { owner }));
      const responses = await Promise.all(commands.map(fn => fn()));
      const permits: string[] = [];
      let closed = false;
      for (let i = 0; i < responses.length; i++) {
        if (i === round % 16) { expect(responses[i].status).toBe(200); closed = true; continue; }
        // Responses need not complete in request order; all admits are still
        // represented in the durable active count, whichever side won the race.
        if (responses[i].status === 200) permits.push((await responses[i].json() as { permit: string }).permit);
        else expect(responses[i].status).toBe(503);
      }
      expect(closed).toBe(true);
      expect(await (await mf.dispatchFetch('https://local.test/write-fence/status')).json()).toMatchObject({ closed: true, active: permits.length });
      const released = await Promise.all(permits.map(permit => post('leave', { permit })));
      expect(released.every(r => r.status === 200)).toBe(true);
      expect((await post('end', { owner })).status).toBe(200);
    }
  } finally { await mf.dispose(); }
}, 60000);
