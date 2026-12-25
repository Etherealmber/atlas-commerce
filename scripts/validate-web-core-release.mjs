/**
 * Validate a packaged web-core release before and after publishing.
 *
 * Checks the manifest contract, commit SHA, zip SHA-256 and size, and that the
 * archive contains index.html plus the hashed assets/index-*.js bundle.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { WEB_CORE_WHATS_NEW_URL, webCoreReleaseChannel } from './web-core-release-gate.mjs';

const REQUIRED_FIELDS = [
  'channel',
  'commitSha',
  'version',
  'builtAt',
  'downloadUrl',
  'sha256',
  'sizeBytes',
  'whatsNewUrl',
];
const SHA_RE = /^[a-f0-9]{64}$/i;
const COMMIT_RE = /^[a-f0-9]{40}$/i;
const SEMVER_RE = /^\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?$/;
const HASHED_INDEX_ASSET_RE = /^assets\/index-[A-Za-z0-9_-]+\.js$/;

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

function assertHttpsUrl(value, field) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw new Error(`${field} must be a valid URL`);
  }
  if (url.protocol !== 'https:') throw new Error(`${field} must use https`);
  if (url.username || url.password) throw new Error(`${field} must not embed credentials`);
  return url;
}

function validateManifest(manifest, expectedCommitSha, expectedWhatsNewUrl) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('manifest.json must contain a JSON object');
  }
  for (const field of REQUIRED_FIELDS) {
    if (manifest[field] === undefined || manifest[field] === null || manifest[field] === '') {
      throw new Error(`manifest.json is missing required field: ${field}`);
    }
  }
  if (manifest.schemaVersion !== undefined && manifest.schemaVersion !== 1) {
    throw new Error('manifest.json has an unsupported schemaVersion');
  }
  if (!['release', 'prerelease'].includes(manifest.channel)) {
    throw new Error('manifest.json channel must be release or prerelease');
  }
  if (!COMMIT_RE.test(String(manifest.commitSha))) {
    throw new Error('manifest.json commitSha must be 40 hex characters');
  }
  if (expectedCommitSha && String(manifest.commitSha).toLowerCase() !== String(expectedCommitSha).toLowerCase()) {
    throw new Error(`manifest commitSha ${manifest.commitSha} does not match triggering commit ${expectedCommitSha}`);
  }
  if (!SEMVER_RE.test(String(manifest.version))) {
    throw new Error('manifest.json version must be semver');
  }
  if (manifest.channel !== webCoreReleaseChannel(manifest.version)) {
    throw new Error(`manifest.json channel ${manifest.channel} does not match version ${manifest.version}`);
  }
  if (Number.isNaN(Date.parse(String(manifest.builtAt)))) {
    throw new Error('manifest.json builtAt must be an ISO timestamp');
  }
  if (!SHA_RE.test(String(manifest.sha256))) {
    throw new Error('manifest.json sha256 must be 64 hex characters');
  }
  const size = Number(manifest.sizeBytes);
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error('manifest.json sizeBytes must be a positive integer');
  }
  const download = assertHttpsUrl(manifest.downloadUrl, 'downloadUrl');
  const downloadPath = download.pathname.toLowerCase();
  if (download.hostname.toLowerCase() === 'api.github.com' || downloadPath.includes('/actions/artifacts/')) {
    throw new Error('downloadUrl must not point to an expiring GitHub Actions artifact');
  }
  if (!download.pathname.endsWith('/web-core-dist.zip')) {
    throw new Error('downloadUrl must point to web-core-dist.zip');
  }
  const expectedAssetPath = `/releases/download/v${manifest.version}/web-core-dist.zip`.toLowerCase();
  if (!decodeURIComponent(download.pathname).toLowerCase().endsWith(expectedAssetPath)) {
    throw new Error('downloadUrl must point to the versioned GitHub Release asset for v' + manifest.version);
  }
  const whatsNew = assertHttpsUrl(manifest.whatsNewUrl, 'whatsNewUrl');
  if (!whatsNew.pathname.replace(/\/+$/, '').endsWith('/whats-new')) {
    throw new Error('whatsNewUrl must point to the web-core What’s New page');
  }
  if (whatsNew.href.toLowerCase().includes('atlas-commerce-desktop')) {
    throw new Error('whatsNewUrl must not point to desktop release notes');
  }
  if (expectedWhatsNewUrl && String(manifest.whatsNewUrl) !== String(expectedWhatsNewUrl)) {
    throw new Error(`whatsNewUrl ${manifest.whatsNewUrl} does not match ${expectedWhatsNewUrl}`);
  }
  if (manifest.minimumDesktopVersion != null && !SEMVER_RE.test(String(manifest.minimumDesktopVersion))) {
    throw new Error('manifest.json minimumDesktopVersion must be semver or null');
  }
  return manifest;
}

function validateChecksums(entries, internalChecksums) {
  if (internalChecksums === undefined) throw new Error('web-core-dist.zip is missing SHA256SUMS.txt');
  const listed = new Map();
  for (const rawLine of internalChecksums.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([a-f0-9]{64})  (.+)$/i.exec(line);
    if (!match) throw new Error(`Invalid SHA256SUMS.txt line: ${line}`);
    const [, hash, rel] = match;
    if (rel === 'SHA256SUMS.txt') throw new Error('SHA256SUMS.txt must not hash itself');
    listed.set(rel, hash.toLowerCase());
  }
  for (const [rel, hash] of listed) {
    const member = entries[rel];
    if (!member) throw new Error(`SHA256SUMS.txt lists missing file: ${rel}`);
    const actual = sha256Hex(member);
    if (actual !== hash) throw new Error(`SHA-256 mismatch for ${rel}`);
  }
  for (const rel of Object.keys(entries)) {
    if (rel !== 'SHA256SUMS.txt' && !listed.has(rel)) {
      throw new Error(`SHA256SUMS.txt does not cover ${rel}`);
    }
  }
}

export function validateWebCoreRelease(options) {
  const dir = resolve(String(options.dir || ''));
  const expectedCommitSha = String(options.expectedCommitSha || options.commit || '').trim();
  const expectedWhatsNewUrl = String(options.expectedWhatsNewUrl || options.whatsNewUrl || WEB_CORE_WHATS_NEW_URL);
  const manifestPath = resolve(String(options.manifestPath || join(dir, 'manifest.json')));
  const zipPath = resolve(String(options.zipPath || join(dir, 'web-core-dist.zip')));
  if (!existsSync(manifestPath)) throw new Error(`manifest.json not found: ${manifestPath}`);
  if (!existsSync(zipPath)) throw new Error(`web-core-dist.zip not found: ${zipPath}`);

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    throw new Error('manifest.json is not valid JSON');
  }
  validateManifest(manifest, expectedCommitSha, expectedWhatsNewUrl);

  const zipBytes = new Uint8Array(readFileSync(zipPath));
  const zipSize = statSync(zipPath).size;
  if (zipBytes.byteLength !== zipSize) throw new Error('Unable to read the complete zip file');
  if (zipSize !== Number(manifest.sizeBytes)) {
    throw new Error(`zip size ${zipSize} does not match manifest sizeBytes ${manifest.sizeBytes}`);
  }
  const zipSha = sha256Hex(zipBytes);
  if (zipSha !== String(manifest.sha256).toLowerCase()) {
    throw new Error(`zip sha256 ${zipSha} does not match manifest sha256 ${manifest.sha256}`);
  }

  let entries;
  try {
    const unzipped = unzipSync(zipBytes);
    entries = Object.fromEntries(
      Object.entries(unzipped).map(([name, data]) => [name.replace(/^\.\//, ''), data]),
    );
  } catch {
    throw new Error('web-core-dist.zip is not a valid zip archive');
  }
  if (!entries['index.html']) throw new Error('web-core-dist.zip is missing index.html');
  const indexHtml = strFromU8(entries['index.html']);
  if (!/\/?assets\/index-[A-Za-z0-9_-]+\.js/.test(indexHtml)) {
    throw new Error('index.html does not reference a hashed assets/index-*.js bundle');
  }
  const hashedAssets = Object.keys(entries).filter((name) => HASHED_INDEX_ASSET_RE.test(name));
  if (hashedAssets.length === 0) {
    throw new Error('web-core-dist.zip is missing hashed assets/index-*.js');
  }
  const referenced = hashedAssets.find((name) => indexHtml.includes(name) || indexHtml.includes(`/${name}`));
  if (!referenced) throw new Error('index.html references a bundle that is missing from the zip');
  validateChecksums(entries, entries['SHA256SUMS.txt'] ? strFromU8(entries['SHA256SUMS.txt']) : undefined);

  return {
    manifest,
    zipPath,
    zipSha256: zipSha,
    zipSize,
    files: Object.keys(entries).sort(),
  };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    out[key] = value;
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateWebCoreRelease({
    dir: args.dir || 'release-out',
    expectedCommitSha: args.commit || process.env.RELEASE_COMMIT_SHA || '',
    expectedWhatsNewUrl: args['whats-new-url'] || WEB_CORE_WHATS_NEW_URL,
    manifestPath: args.manifest,
    zipPath: args.zip,
  });
  console.log(
    `Valid web-core release ${result.manifest.version} commit=${result.manifest.commitSha} `
    + `zip=${result.zipSize} bytes sha256=${result.zipSha256}`,
  );
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  main();
}
