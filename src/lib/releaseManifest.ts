/**
 * Shared release manifest contract for `cdn1.afmarbre.com`, the Kotlin
 * Android updater and atlas-commerce-desktop / web-core.
 *
 * Canonical channels are `release` and `prerelease`. Legacy desktop manifests
 * that still use `stable` are accepted and normalized to `release`.
 *
 * Mirror order:
 *   1. `https://cdn1.afmarbre.com/<asset.path>`
 *   2. GitHub Releases asset URL
 *   3. allow-listed GitHub proxies, in declared order
 */

export type ReleaseChannel = 'release' | 'prerelease';

export const RELEASE_CHANNELS: readonly ReleaseChannel[] = ['release', 'prerelease'];
export const CDN1_ORIGIN = 'https://cdn1.afmarbre.com';
export const DEFAULT_GITHUB_REPO = 'Etherealmber/atlas-commerce-desktop';
export const DEFAULT_ALLOWED_GITHUB_PROXIES: readonly string[] = [
  'https://ghproxy.net/',
  'https://ghfast.top/',
];

export type ReleaseAsset = {
  platform: string;
  arch: string;
  kind: string;
  filename: string;
  /** Relative R2 key under `app-updates/`. */
  path: string;
  sha256: string;
  size_bytes?: number;
  /** Optional detached signature (for example minisign/base64). */
  signature?: string | null;
};

export type ReleaseManifest = {
  schema_version: 1;
  channel: ReleaseChannel;
  /** Desktop / Android app version. */
  version: string;
  /** Active embedded web-core version. */
  web_version: string;
  /** Rust core version when bundled. */
  rust_version: string | null;
  published_at?: string;
  mandatory: boolean;
  minimum_version: string | null;
  notes: string;
  github_repo: string;
  assets: ReleaseAsset[];
};

export type MirrorSource = 'cdn1' | 'github' | 'proxy';
export type MirrorEntry = { source: MirrorSource; url: string };

const SEMVER_RE = /^(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const SAFE_PATH_RE = /^[A-Za-z0-9._/-]+$/;

export function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_RE.test(value);
}

function normalizeSemver(raw: unknown, field: string): string {
  const value = String(raw ?? '').trim().replace(/^v/i, '');
  const match = SEMVER_RE.exec(value);
  if (!match) throw new Error(`Invalid ${field}: semver required`);
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3] ?? 0);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    throw new Error(`Invalid ${field}: semver out of range`);
  }
  return `${major}.${minor}.${patch}${match[4] ? `-${match[4]}` : ''}`;
}

export function normalizeReleaseChannel(raw: unknown): ReleaseChannel {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value === 'release' || value === 'stable') return 'release';
  if (value === 'prerelease') return 'prerelease';
  throw new Error('Invalid channel: expected release or prerelease');
}

/** Release clients accept only release manifests; prerelease clients accept both. */
export function channelAccepts(manifestChannel: ReleaseChannel, requested: ReleaseChannel): boolean {
  return manifestChannel === requested || requested === 'prerelease';
}

function normalizeAssetPath(raw: unknown, field: string): string {
  const path = String(raw ?? '').trim().replace(/^\/+/, '');
  if (!path || !SAFE_PATH_RE.test(path) || path.includes('..') || path.split('/').some((part) => part === '.' || part === '')) {
    throw new Error(`Invalid ${field}: unsafe relative path`);
  }
  if (!path.startsWith('app-updates/')) {
    throw new Error(`Invalid ${field}: path must start with app-updates/`);
  }
  return path;
}

function normalizeAsset(raw: unknown, index: number): ReleaseAsset {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`Invalid asset at index ${index}`);
  const a = raw as Record<string, unknown>;
  const filename = String(a.filename ?? '').trim();
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    throw new Error(`Invalid asset.filename at index ${index}`);
  }
  if (!isSha256Hex(a.sha256)) throw new Error(`Invalid asset.sha256 at index ${index}: 64 hex characters required`);
  const signature = a.signature == null ? null : String(a.signature).trim();
  if (signature !== null && (!signature || signature.length > 1024)) {
    throw new Error(`Invalid asset.signature at index ${index}`);
  }
  const size = a.size_bytes == null ? undefined : Number(a.size_bytes);
  if (size !== undefined && (!Number.isSafeInteger(size) || size < 0)) {
    throw new Error(`Invalid asset.size_bytes at index ${index}`);
  }
  return {
    platform: String(a.platform ?? '').trim().toLowerCase(),
    arch: String(a.arch ?? 'universal').trim().toLowerCase(),
    kind: String(a.kind ?? 'archive').trim().toLowerCase(),
    filename,
    path: normalizeAssetPath(a.path, `asset.path at index ${index}`),
    sha256: String(a.sha256).toLowerCase(),
    ...(size !== undefined ? { size_bytes: size } : {}),
    signature,
  };
}

export function parseReleaseManifest(
  raw: unknown,
  options: { expectedChannel?: ReleaseChannel } = {},
): ReleaseManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid manifest: object required');
  const input = raw as Record<string, unknown>;
  if (input.schema_version !== undefined && input.schema_version !== 1) {
    throw new Error('Invalid manifest: unsupported schema_version');
  }
  const channel = normalizeReleaseChannel(input.channel);
  const requested = options.expectedChannel ? normalizeReleaseChannel(options.expectedChannel) : null;
  if (requested && !channelAccepts(channel, requested)) {
    throw new Error(`Channel mismatch: manifest is ${channel}, expected ${requested}`);
  }
  const version = normalizeSemver(input.version, 'version');
  const webVersion = normalizeSemver(input.web_version, 'web_version');
  const rustVersion = input.rust_version == null || input.rust_version === ''
    ? null
    : normalizeSemver(input.rust_version, 'rust_version');
  const minimumVersion = input.minimum_version == null || input.minimum_version === ''
    ? null
    : normalizeSemver(input.minimum_version, 'minimum_version');
  if (!Array.isArray(input.assets) || input.assets.length === 0) {
    throw new Error('Invalid manifest: at least one asset is required');
  }
  const assets = input.assets.map((asset, index) => normalizeAsset(asset, index));
  const repo = String(input.github_repo ?? DEFAULT_GITHUB_REPO).trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error('Invalid github_repo');
  return {
    schema_version: 1,
    channel,
    version,
    web_version: webVersion,
    rust_version: rustVersion,
    published_at: input.published_at ? String(input.published_at) : undefined,
    mandatory: input.mandatory === true,
    minimum_version: minimumVersion,
    notes: String(input.notes ?? ''),
    github_repo: repo,
    assets,
  };
}

export function buildGithubAssetUrl(manifest: Pick<ReleaseManifest, 'version' | 'github_repo'>, asset: ReleaseAsset): string {
  const repo = manifest.github_repo || DEFAULT_GITHUB_REPO;
  return `https://github.com/${repo}/releases/download/v${manifest.version}/${encodeURIComponent(asset.filename)}`;
}

/** Return the CDN -> GitHub -> allow-listed proxy URL list for one asset. */
export function buildMirrorOrder(
  manifest: Pick<ReleaseManifest, 'version' | 'github_repo'>,
  asset: ReleaseAsset,
  options: { cdnBase?: string; proxies?: readonly string[] } = {},
): MirrorEntry[] {
  const cdnBase = String(options.cdnBase || CDN1_ORIGIN).replace(/\/+$/, '');
  const mirrors: MirrorEntry[] = [
    { source: 'cdn1', url: `${cdnBase}/${asset.path}` },
  ];
  const githubUrl = buildGithubAssetUrl(manifest, asset);
  mirrors.push({ source: 'github', url: githubUrl });
  const allowed = new Set(DEFAULT_ALLOWED_GITHUB_PROXIES);
  for (const proxy of options.proxies ?? DEFAULT_ALLOWED_GITHUB_PROXIES) {
    const normalized = proxy.endsWith('/') ? proxy : `${proxy}/`;
    if (!allowed.has(normalized)) continue;
    mirrors.push({ source: 'proxy', url: `${normalized}${githubUrl}` });
  }
  return mirrors;
}

/** Verify downloaded bytes against an asset SHA-256 using Web Crypto. */
export async function verifyAssetSha256(asset: Pick<ReleaseAsset, 'sha256'>, bytes: Uint8Array | ArrayBuffer): Promise<boolean> {
  if (!isSha256Hex(asset.sha256) || typeof crypto === 'undefined' || !crypto.subtle) return false;
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = new Uint8Array(source.byteLength);
  copy.set(source);
  const digest = await crypto.subtle.digest('SHA-256', copy);
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return hex === asset.sha256.toLowerCase();
}
