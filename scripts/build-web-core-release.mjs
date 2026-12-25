/**
 * Build a durable web-core release package from a verified dist/client dir.
 *
 * Outputs:
 *   web-core-dist.zip  - dist/client contents plus a fresh SHA256SUMS.txt
 *   manifest.json      - versioned updater manifest (sha256 and size match the zip)
 *   SHA256SUMS.txt     - release-level checksum for web-core-dist.zip
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import {
  WEB_CORE_RELEASE_REPO,
  WEB_CORE_WHATS_NEW_URL,
  webCoreReleaseChannel,
  webCoreReleaseTag,
} from './web-core-release-gate.mjs';

const SHA_RE = /^[a-f0-9]{40}$/i;
const SEMVER_RE = /^\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?$/;
const HASHED_INDEX_ASSET_RE = /\/?assets\/index-[A-Za-z0-9_-]+\.js/;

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

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

function listFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry);
      const info = statSync(full);
      if (info.isDirectory()) walk(full);
      else if (info.isFile()) files.push(full);
    }
  };
  walk(root);
  return files;
}

export function buildWebCoreRelease(options) {
  const distDir = resolve(String(options.distDir || ''));
  const outDir = resolve(String(options.outDir || ''));
  const commitSha = String(options.commitSha || '').trim().toLowerCase();
  const version = String(options.version || '').trim().replace(/^v/i, '');
  const builtAt = String(options.builtAt || new Date().toISOString());
  const repo = String(options.repo || WEB_CORE_RELEASE_REPO);
  const whatsNewUrl = String(options.whatsNewUrl || WEB_CORE_WHATS_NEW_URL);

  if (!existsSync(distDir) || !statSync(distDir).isDirectory()) {
    throw new Error(`Verified dist directory not found: ${distDir}`);
  }
  if (!SHA_RE.test(commitSha)) throw new Error('commitSha must be 40 hex characters');
  if (!SEMVER_RE.test(version)) throw new Error(`Invalid version: ${version || '(empty)'}`);
  const tag = String(options.tag || webCoreReleaseTag(version));
  if (tag !== webCoreReleaseTag(version)) throw new Error(`Release tag ${tag} does not match version ${version}`);
  const channel = options.channel === 'prerelease' || options.channel === 'release'
    ? options.channel
    : webCoreReleaseChannel(version);
  if (channel !== webCoreReleaseChannel(version)) throw new Error(`Release channel ${channel} does not match version ${version}`);
  if (Number.isNaN(Date.parse(builtAt))) throw new Error(`Invalid builtAt timestamp: ${builtAt}`);
  if (!/^https:\/\//.test(whatsNewUrl)) throw new Error('whatsNewUrl must use https');

  const indexHtmlPath = join(distDir, 'index.html');
  if (!existsSync(indexHtmlPath)) throw new Error('Verified dist is missing index.html');
  const indexHtml = readFileSync(indexHtmlPath, 'utf8');
  if (!HASHED_INDEX_ASSET_RE.test(indexHtml)) {
    throw new Error('index.html does not reference a hashed assets/index-*.js bundle');
  }

  const sourceFiles = listFiles(distDir)
    .map((full) => ({ full, rel: relative(distDir, full).split(sep).join('/') }))
    .filter(({ rel }) => rel !== 'SHA256SUMS.txt');
  if (!sourceFiles.some(({ rel }) => HASHED_INDEX_ASSET_RE.test(`/${rel}`))) {
    throw new Error('Verified dist has no hashed assets/index-*.js file');
  }

  const zipEntries = {};
  const fileSums = [];
  for (const { full, rel } of sourceFiles) {
    const data = new Uint8Array(readFileSync(full));
    zipEntries[rel] = data;
    fileSums.push(`${sha256Hex(data)}  ${rel}`);
  }
  const internalChecksums = `${fileSums.join('\n')}\n`;
  zipEntries['SHA256SUMS.txt'] = strToU8(internalChecksums);

  const zipBytes = zipSync(zipEntries, { level: 6 });
  const zipSha = sha256Hex(zipBytes);
  const zipSize = zipBytes.byteLength;
  const baseUrl = `https://github.com/${repo}/releases/download/${tag}`;
  const manifest = {
    schemaVersion: 1,
    channel,
    commitSha,
    version,
    builtAt,
    downloadUrl: `${baseUrl}/web-core-dist.zip`,
    sha256: zipSha,
    sizeBytes: zipSize,
    whatsNewUrl,
    minimumDesktopVersion: options.minimumDesktopVersion || null,
    notesSummary: String(
      options.notesSummary
        || `Interface web Atlas Commerce ${version} (commit ${commitSha.slice(0, 7)}). Voir la page Nouveautés web-core.`,
    ),
    checksumsUrl: `${baseUrl}/SHA256SUMS.txt`,
  };

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'web-core-dist.zip'), zipBytes);
  writeFileSync(join(outDir, 'SHA256SUMS.txt'), `${zipSha}  web-core-dist.zip\n`);
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  return { manifest, zipPath: join(outDir, 'web-core-dist.zip'), manifestPath: join(outDir, 'manifest.json') };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = buildWebCoreRelease({
    distDir: args.dist || 'dist/client',
    outDir: args.out || 'release-out',
    commitSha: args.commit || process.env.RELEASE_COMMIT_SHA || '',
    version: args.version || process.env.RELEASE_VERSION || '',
    builtAt: args['built-at'] || process.env.RELEASE_BUILT_AT || undefined,
    tag: args.tag || undefined,
    channel: args.channel || undefined,
    whatsNewUrl: args['whats-new-url'] || WEB_CORE_WHATS_NEW_URL,
    minimumDesktopVersion: args['minimum-desktop-version'] || null,
    notesSummary: args.notes || undefined,
  });
  console.log(`Built ${result.zipPath}`);
  console.log(`SHA-256 ${result.manifest.sha256} (${result.manifest.sizeBytes} bytes)`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  main();
}
