import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildWebCoreRelease } from './build-web-core-release.mjs';
import { validateWebCoreRelease } from './validate-web-core-release.mjs';
import {
  WEB_CORE_WHATS_NEW_URL,
  isWebCoreReleaseEligible,
  releaseCommitShaFromEvent,
  webCoreReleaseChannel,
  webCoreReleaseTag,
} from './web-core-release-gate.mjs';

const COMMIT = 'a'.repeat(40);
const tempDirs = [];

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'web-core-release-'));
  tempDirs.push(root);
  const distDir = join(root, 'dist-client');
  mkdirSync(join(distDir, 'assets'), { recursive: true });
  writeFileSync(
    join(distDir, 'index.html'),
    '<!doctype html><script type="module" src="/assets/index-AbC123xy.js"></script>',
  );
  writeFileSync(join(distDir, 'assets', 'index-AbC123xy.js'), 'console.log("web-core");\n');
  writeFileSync(join(distDir, 'assets', 'index-AbC123xy.css'), 'body{color:#111}\n');
  const outDir = join(root, 'out');
  buildWebCoreRelease({
    distDir,
    outDir,
    commitSha: COMMIT,
    version: '0.9.8-beta',
    builtAt: '2026-12-25T12:00:00Z',
    whatsNewUrl: WEB_CORE_WHATS_NEW_URL,
  });
  return { root, distDir, outDir };
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

describe('web-core release package validation', () => {
  it('builds a zip with index.html, hashed assets and matching manifest sha256 and size', () => {
    const { outDir } = makeFixture();
    const result = validateWebCoreRelease({ dir: outDir, expectedCommitSha: COMMIT });
    assert.equal(result.manifest.channel, 'release');
    assert.equal(result.manifest.commitSha, COMMIT);
    assert.equal(result.manifest.version, '0.9.8-beta');
    assert.equal(result.manifest.whatsNewUrl, WEB_CORE_WHATS_NEW_URL);
    assert.equal(webCoreReleaseTag('0.9.8-beta'), 'v0.9.8-beta');
    assert.equal(webCoreReleaseChannel('0.9.8-beta'), 'release');
    assert.equal(webCoreReleaseChannel('0.9.9-alpha.1'), 'prerelease');
    assert.equal(webCoreReleaseTag('0.9.9-alpha.1'), 'v0.9.9-alpha.1');
    assert.match(result.manifest.downloadUrl, /\/releases\/download\/v0\.9\.8-beta\/web-core-dist\.zip$/);
    assert.doesNotMatch(result.manifest.downloadUrl, /web-core-latest/);
    assert.ok(result.files.includes('index.html'));
    assert.ok(result.files.some((name) => name.startsWith('assets/index-') && name.endsWith('.js')));
    assert.ok(result.files.includes('SHA256SUMS.txt'));
    assert.equal(result.zipSha256, result.manifest.sha256);
    assert.equal(result.zipSize, result.manifest.sizeBytes);
  });

  it('publishes alpha versions as prereleases with a matching channel', () => {
    const { root, distDir } = makeFixture();
    const outDir = join(root, 'alpha-out');
    const result = buildWebCoreRelease({
      distDir,
      outDir,
      commitSha: COMMIT,
      version: '0.9.9-alpha.1',
      builtAt: '2026-12-25T12:00:00Z',
      whatsNewUrl: WEB_CORE_WHATS_NEW_URL,
    });
    assert.equal(result.manifest.channel, 'prerelease');
    assert.equal(result.manifest.version, '0.9.9-alpha.1');
    assert.match(result.manifest.downloadUrl, /\/releases\/download\/v0\.9\.9-alpha\.1\/web-core-dist\.zip$/);
    const validated = validateWebCoreRelease({ dir: outDir, expectedCommitSha: COMMIT });
    assert.equal(validated.manifest.channel, 'prerelease');
    assert.throws(
      () => buildWebCoreRelease({ distDir, outDir, commitSha: COMMIT, version: '0.9.9-alpha.1', channel: 'release' }),
      /channel release does not match version/,
    );
  });

  it('rejects a manifest whose commitSha does not match the triggering commit', () => {
    const { outDir } = makeFixture();
    assert.throws(
      () => validateWebCoreRelease({ dir: outDir, expectedCommitSha: 'b'.repeat(40) }),
      /does not match triggering commit/,
    );
  });

  it('rejects a zip whose digest does not match the manifest', () => {
    const { outDir } = makeFixture();
    const zipPath = join(outDir, 'web-core-dist.zip');
    const bytes = readFileSync(zipPath);
    bytes[bytes.length - 1] ^= 0xff;
    writeFileSync(zipPath, bytes);
    assert.throws(
      () => validateWebCoreRelease({ dir: outDir, expectedCommitSha: COMMIT }),
      /does not match manifest sha256|not a valid zip/,
    );
  });

  it('rejects a manifest with missing required fields or bad URLs', () => {
    const { outDir } = makeFixture();
    const manifestPath = join(outDir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, whatsNewUrl: 'https://github.com/Etherealmber/atlas-commerce-desktop/releases' }));
    assert.throws(
      () => validateWebCoreRelease({ dir: outDir, expectedCommitSha: COMMIT }),
      /What’s New page|desktop release notes/,
    );
    const missing = { ...manifest };
    delete missing.sha256;
    writeFileSync(manifestPath, JSON.stringify(missing));
    assert.throws(
      () => validateWebCoreRelease({ dir: outDir, expectedCommitSha: COMMIT }),
      /missing required field: sha256/,
    );
  });

  it('rejects a zip without index.html or a hashed asset', () => {
    const { root, distDir } = makeFixture();
    const outDir = join(root, 'bad-out');
    writeFileSync(join(distDir, 'index.html'), '<html><body>no bundle</body></html>');
    assert.throws(
      () => buildWebCoreRelease({
        distDir,
        outDir,
        commitSha: COMMIT,
        version: '0.9.8-beta',
        builtAt: '2026-12-25T12:00:00Z',
      }),
      /hashed assets\/index-\*\.js/,
    );
  });
});

describe('web-core release trigger eligibility', () => {
  it('allows only a successful main push workflow_run or a manual main dispatch', () => {
    const run = (overrides = {}) => ({
      workflow_run: {
        conclusion: 'success',
        event: 'push',
        head_branch: 'main',
        head_sha: COMMIT,
        ...overrides,
      },
    });
    assert.equal(isWebCoreReleaseEligible('workflow_run', run()), true);
    assert.equal(isWebCoreReleaseEligible('workflow_run', run({ conclusion: 'failure' })), false);
    assert.equal(isWebCoreReleaseEligible('workflow_run', run({ conclusion: 'cancelled' })), false);
    assert.equal(isWebCoreReleaseEligible('workflow_run', run({ event: 'pull_request' })), false);
    assert.equal(isWebCoreReleaseEligible('workflow_run', run({ head_branch: 'feature' })), false);
    assert.equal(isWebCoreReleaseEligible('workflow_run', run({ head_sha: 'bad' })), false);
    assert.equal(isWebCoreReleaseEligible('pull_request', {}), false);
    assert.equal(isWebCoreReleaseEligible('workflow_dispatch', { ref: 'refs/heads/main' }), true);
    assert.equal(isWebCoreReleaseEligible('workflow_dispatch', { ref: 'refs/pull/1/merge' }), false);
    assert.equal(releaseCommitShaFromEvent('workflow_run', run(), 'fallback'), COMMIT);
    assert.equal(releaseCommitShaFromEvent('workflow_dispatch', { ref: 'refs/heads/main' }, 'f'.repeat(40)), 'f'.repeat(40));
  });

  it('keeps the workflow gated to successful main runs and never pull_request', () => {
    const workflow = readFileSync('.github/workflows/web-core-release.yml', 'utf8');
    assert.doesNotMatch(workflow, /^\s*pull_request:/m);
    assert.match(workflow, /workflow_run:/);
    assert.match(workflow, /workflows:\s*\["Frontend guard \(client\)"\]/);
    assert.match(workflow, /types:\s*\[completed\]/);
    assert.match(workflow, /github\.event\.workflow_run\.conclusion == 'success'/);
    assert.match(workflow, /github\.event\.workflow_run\.event == 'push'/);
    assert.match(workflow, /github\.event\.workflow_run\.head_branch == 'main'/);
    assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
    assert.doesNotMatch(workflow, /web-core-latest/);
    assert.match(workflow, /RELEASE_TAG="v\$\{RELEASE_VERSION\}"/);
    assert.match(workflow, /gh release create "\$TAG"/);
    assert.match(workflow, /RELEASE_CHANNEL=/);
    assert.match(workflow, /--channel "\$RELEASE_CHANNEL"/);
    assert.match(workflow, /PRERELEASE_FLAG="--prerelease"/);
    assert.match(workflow, /--prerelease/);
    assert.match(workflow, /manifest\.json/);
    assert.match(workflow, /web-core-dist\.zip/);
    assert.doesNotMatch(workflow, /download-artifact/);
    assert.match(workflow, /npm run build/);
  });
});
