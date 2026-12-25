/**
 * Manifest contract for versioned web-core GitHub Releases.
 *
 * Each version is its own public Release (tag `v<version>`, for example
 * `v0.9.8-beta`) with manifest.json and web-core-dist.zip assets. The desktop
 * updater lists releases without authentication and reads the manifest of the
 * newest versioned release that carries one.
 *
 * This channel only carries the web-core interface bundle. Desktop app
 * releases stay in their own repository and release notes.
 */
import { channelAccepts, isSha256Hex, normalizeReleaseChannel, type ReleaseChannel } from './releaseManifest';

export const WEB_CORE_RELEASE_REPO = 'Etherealmber/atlas-commerce';
export const WEB_CORE_RELEASES_API_URL =
  `https://api.github.com/repos/${WEB_CORE_RELEASE_REPO}/releases?per_page=30`;
export const WEB_CORE_WHATS_NEW_URL = 'https://stock.afmarbre.com/whats-new';
export const WEB_CORE_TAG_RE = /^v\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?$/;

/** Each version has its own release tag, for example v0.9.8-beta. */
export function webCoreReleaseTag(version: string): string {
  const normalized = String(version || '').trim().replace(/^v/i, '');
  if (!SEMVER_RE.test(normalized)) throw new Error(`Invalid web-core version: ${version || '(empty)'}`);
  return `v${normalized}`;
}

/** Alpha and RC versions are GitHub prereleases; beta versions stay normal releases. */
export function isWebCorePrereleaseVersion(version: string): boolean {
  return /-(?:alpha|rc)(?:[.-]|$)/i.test(String(version || '').trim());
}

export { channelAccepts };

export function webCoreReleaseManifestUrl(version: string, repo = WEB_CORE_RELEASE_REPO): string {
  return `https://github.com/${repo}/releases/download/${webCoreReleaseTag(version)}/manifest.json`;
}

export type WebCoreReleaseManifest = {
  schemaVersion: 1;
  channel: ReleaseChannel;
  commitSha: string;
  version: string;
  builtAt: string;
  downloadUrl: string;
  sha256: string;
  sizeBytes: number;
  whatsNewUrl: string;
  minimumDesktopVersion: string | null;
  notesSummary: string;
  checksumsUrl?: string;
};

const COMMIT_RE = /^[a-f0-9]{40}$/i;
const SEMVER_RE = /^\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?$/;

function requiredString(input: Record<string, unknown>, field: string): string {
  const value = input[field];
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid web-core manifest: missing ${field}`);
  }
  return value.trim();
}

function httpsUrl(value: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid web-core manifest: ${field} must be a URL`);
  }
  if (url.protocol !== 'https:') throw new Error(`Invalid web-core manifest: ${field} must use https`);
  if (url.username || url.password) throw new Error(`Invalid web-core manifest: ${field} must not embed credentials`);
  return url;
}

export function parseWebCoreReleaseManifest(raw: unknown): WebCoreReleaseManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid web-core manifest: object required');
  }
  const input = raw as Record<string, unknown>;
  if (input.schemaVersion !== undefined && input.schemaVersion !== 1) {
    throw new Error('Invalid web-core manifest: unsupported schemaVersion');
  }
  const channel = normalizeReleaseChannel(input.channel);
  const commitSha = requiredString(input, 'commitSha').toLowerCase();
  if (!COMMIT_RE.test(commitSha)) throw new Error('Invalid web-core manifest: commitSha must be 40 hex characters');
  const version = requiredString(input, 'version').replace(/^v/i, '');
  if (!SEMVER_RE.test(version)) throw new Error('Invalid web-core manifest: version must be semver');
  const builtAt = requiredString(input, 'builtAt');
  if (Number.isNaN(Date.parse(builtAt))) throw new Error('Invalid web-core manifest: builtAt must be a timestamp');
  if (!isSha256Hex(input.sha256)) throw new Error('Invalid web-core manifest: sha256 must be 64 hex characters');
  const sizeBytes = Number(input.sizeBytes);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    throw new Error('Invalid web-core manifest: sizeBytes must be a positive integer');
  }
  const downloadUrl = requiredString(input, 'downloadUrl');
  const download = httpsUrl(downloadUrl, 'downloadUrl');
  if (download.hostname.toLowerCase() === 'api.github.com' || download.pathname.toLowerCase().includes('/actions/artifacts/')) {
    throw new Error('Invalid web-core manifest: downloadUrl must not use an Actions artifact');
  }
  const expectedAssetPath = `/releases/download/${webCoreReleaseTag(version)}/web-core-dist.zip`.toLowerCase();
  if (!decodeURIComponent(download.pathname).toLowerCase().endsWith(expectedAssetPath)) {
    throw new Error('Invalid web-core manifest: downloadUrl must match the versioned GitHub Release asset');
  }
  const whatsNewUrl = requiredString(input, 'whatsNewUrl');
  const whatsNew = httpsUrl(whatsNewUrl, 'whatsNewUrl');
  if (!whatsNew.pathname.replace(/\/+$/, '').endsWith('/whats-new')) {
    throw new Error('Invalid web-core manifest: whatsNewUrl must be the web-core What’s New page');
  }
  if (whatsNew.href.toLowerCase().includes('atlas-commerce-desktop')) {
    throw new Error('Invalid web-core manifest: whatsNewUrl must not point to desktop notes');
  }
  const minimumDesktopVersion = input.minimumDesktopVersion == null || input.minimumDesktopVersion === ''
    ? null
    : String(input.minimumDesktopVersion).trim().replace(/^v/i, '');
  if (minimumDesktopVersion && !SEMVER_RE.test(minimumDesktopVersion)) {
    throw new Error('Invalid web-core manifest: minimumDesktopVersion must be semver or null');
  }
  const checksumsUrl = input.checksumsUrl == null || input.checksumsUrl === ''
    ? undefined
    : httpsUrl(String(input.checksumsUrl).trim(), 'checksumsUrl').href;
  return {
    schemaVersion: 1,
    channel,
    commitSha,
    version,
    builtAt,
    downloadUrl,
    sha256: String(input.sha256).toLowerCase(),
    sizeBytes,
    whatsNewUrl,
    minimumDesktopVersion,
    notesSummary: String(input.notesSummary ?? input.notes ?? '').trim(),
    ...(checksumsUrl ? { checksumsUrl } : {}),
  };
}

export function shortCommitSha(sha: string): string {
  return String(sha || '').slice(0, 7);
}
