import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { cargoEnvironment, resolveCargo } from './resolve-cargo.mjs';

test('resolves override, PATH and rustup fallback without a shell', () => {
  const root = mkdtempSync(join(tmpdir(), 'atlas-cargo-'));
  try {
    const name = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
    const create = (dir) => { mkdirSync(dir, { recursive: true }); const path = join(dir, name); writeFileSync(path, ''); chmodSync(path, 0o755); return path; };
    const override = create(join(root, 'override'));
    const inPath = create(join(root, 'path'));
    const fallback = create(join(root, 'home', '.cargo', 'bin'));
    const env = { HOME: join(root, 'home'), PATH: dirname(inPath), CARGO: override };
    assert.equal(resolveCargo(env), override);
    assert.equal(resolveCargo({ ...env, CARGO: '' }), inPath);
    assert.equal(resolveCargo({ ...env, CARGO: '', PATH: '' }), fallback);
    assert.throws(() => resolveCargo({ ...env, CARGO: join(root, 'missing') }), /CARGO/);
    assert.throws(() => resolveCargo({ HOME: root, PATH: '' }), /cargo not found/);
    assert.equal(cargoEnvironment(fallback, env).PATH, `${dirname(fallback)}${delimiter}${env.PATH}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
