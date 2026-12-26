/**
 * Desktop/web-core update client. Every function is a clean no-op in a normal
 * browser: `window.atlasDesktop` is absent, so nothing is called and no state
 * is written. In the desktop WebView the native host owns versions, mirrors
 * and update settings; tokens stay in the OS vault.
 */
import {
  getDesktopApiProxy,
  getDesktopBridge,
  type DesktopReleaseChannel,
  type DesktopUpdateSettings,
  type DesktopUpdateState,
} from './desktopBridge';
import type { ReleaseChannel } from './releaseManifest';
import { isStrictOfflineMode } from './offlineMode';
import { getDesktopBusyState } from './desktopBusyState';
import {
  WEB_CORE_RELEASES_API_URL,
  WEB_CORE_TAG_RE,
  channelAccepts,
  parseWebCoreReleaseManifest,
  type WebCoreReleaseManifest,
} from './webCoreReleaseManifest';

export type DesktopUpdateScope = 'web-core' | 'full';

export type WebCoreUpdateStatus = {
  supported: boolean;
  webVersion: string;
  webCommit: string;
  rustVersion: string;
  channel: ReleaseChannel;
  activeMirror: string;
  updateAutoSilent: boolean;
  updateAutoDownload: boolean;
  autostart: boolean;
  webCoreUpdateAvailable: boolean;
  fullUpdateAvailable: boolean;
  availableVersion: string;
};

function normalizeChannel(raw: unknown): ReleaseChannel {
  return String(raw || '').toLowerCase() === 'prerelease' ? 'prerelease' : 'release';
}

function statusFrom(raw: DesktopUpdateState | null | undefined): WebCoreUpdateStatus {
  const state = raw || {};
  const available = state.available_version ?? state.availableVersion ?? null;
  return {
    supported: true,
    webVersion: String(state.web_version ?? state.webVersion ?? ''),
    webCommit: String(state.web_commit ?? state.web_commit_sha ?? state.webCommit ?? ''),
    rustVersion: String(state.rust_version ?? state.rustVersion ?? ''),
    channel: normalizeChannel(state.channel),
    activeMirror: String(state.active_mirror ?? state.activeMirror ?? state.mirror_source ?? ''),
    updateAutoSilent: state.update_auto_silent === true,
    updateAutoDownload: state.update_auto_download === true,
    autostart: state.autostart === true,
    webCoreUpdateAvailable: state.web_core_update_available === true,
    fullUpdateAvailable: state.full_update_available === true,
    availableVersion: available == null ? '' : String(available),
  };
}

/** True only inside the desktop host bridge. */
export function isDesktopUpdatesAvailable(): boolean {
  return getDesktopBridge() !== null;
}

type ReleaseAsset = { name?: unknown; browser_download_url?: unknown };
type ReleaseEntry = { tag_name?: unknown; draft?: unknown; prerelease?: unknown; assets?: unknown };
export type FetchWebCoreReleaseOptions = {
  /** release lists only normal public releases; prerelease accepts both. */
  channel?: ReleaseChannel;
  signal?: AbortSignal;
};

function safeFetch(url: string, accept: string, signal?: AbortSignal): Promise<Response> {
  return fetch(url, {
    method: 'GET',
    headers: { Accept: accept },
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'follow',
    signal,
  });
}

/**
 * Fetch the newest versioned public web-core release manifest.
 * Lists public GitHub Releases without authentication, including public
 * prereleases, then reads the newest manifest allowed for the requested
 * channel. No token, cookie or localStorage value is sent.
 */
export async function fetchLatestWebCoreRelease(
  options: FetchWebCoreReleaseOptions | AbortSignal = {},
): Promise<WebCoreReleaseManifest | null> {
  if (isStrictOfflineMode()) return null;
  try {
    const isSignal = !!options && typeof options === 'object' && 'aborted' in options;
    const opts: FetchWebCoreReleaseOptions = isSignal ? { signal: options as AbortSignal } : options;
    const channel: ReleaseChannel = normalizeChannel(opts.channel);
    const signal = opts.signal;
    const listResponse = await safeFetch(WEB_CORE_RELEASES_API_URL, 'application/vnd.github+json', signal);
    if (!listResponse.ok) return null;
    const releases: unknown = await listResponse.json();
    if (!Array.isArray(releases)) return null;
    for (const raw of releases as ReleaseEntry[]) {
      if (!raw || typeof raw !== 'object' || raw.draft === true) continue;
      if (channel === 'release' && raw.prerelease === true) continue;
      const tag = String(raw.tag_name || '');
      if (!WEB_CORE_TAG_RE.test(tag)) continue;
      const assets = Array.isArray(raw.assets) ? raw.assets as ReleaseAsset[] : [];
      const manifestAsset = assets.find((asset) => asset && typeof asset === 'object'
        && asset.name === 'manifest.json'
        && typeof asset.browser_download_url === 'string');
      if (!manifestAsset) continue;
      const manifestUrl = String(manifestAsset.browser_download_url);
      if (!manifestUrl.startsWith('https://github.com/') || !manifestUrl.endsWith(`/${tag}/manifest.json`)) continue;
      const tagVersion = tag.replace(/^v/i, '');
      const manifestResponse = await safeFetch(manifestUrl, 'application/json', signal);
      if (!manifestResponse.ok) continue;
      const manifest = parseWebCoreReleaseManifest(await manifestResponse.json());
      if (manifest.version !== tagVersion) continue;
      if (!channelAccepts(manifest.channel, channel)) continue;
      return manifest;
    }
    return null;
  } catch {
    return null;
  }
}

/** Read active web-core version, channel, mirror source and update settings. */
export async function getWebCoreUpdateStatus(): Promise<WebCoreUpdateStatus | null> {
  const bridge = getDesktopBridge();
  if (!bridge) return null;
  if (typeof bridge.getUpdateStatus !== 'function') return statusFrom(null);
  try {
    const envelope = await bridge.getUpdateStatus();
    if (envelope?.status === 'ok') return statusFrom(envelope.update);
  } catch { /* keep the safe defaults */ }
  return statusFrom(null);
}

async function updateAction(
  scope: DesktopUpdateScope,
  action: 'checkUpdate' | 'applyUpdate',
  channel?: DesktopReleaseChannel,
): Promise<WebCoreUpdateStatus | null> {
  // Never run update checks/actions while strict offline or while work is busy.
  if (isStrictOfflineMode() || getDesktopBusyState().busy) return null;
  const bridge = getDesktopBridge();
  if (!bridge) return null;
  const method = bridge[action];
  if (typeof method !== 'function') return null;
  try {
    const envelope = await method({ channel, scope });
    if (envelope?.status === 'ok') return statusFrom(envelope.update);
  } catch { /* no-op failure */ }
  return null;
}

/** Check for a web-core-only update or a full desktop update. */
export function checkDesktopUpdate(scope: DesktopUpdateScope, channel?: DesktopReleaseChannel): Promise<WebCoreUpdateStatus | null> {
  return updateAction(scope, 'checkUpdate', channel);
}

/** Apply a web-core-only update or a full desktop update. */
export function applyDesktopUpdate(scope: DesktopUpdateScope, channel?: DesktopReleaseChannel): Promise<WebCoreUpdateStatus | null> {
  return updateAction(scope, 'applyUpdate', channel);
}

/** Save autostart / auto-download / silent update settings on the desktop host. */
export async function saveDesktopUpdateSettings(settings: DesktopUpdateSettings): Promise<boolean> {
  if (isStrictOfflineMode()) return false;
  const bridge = getDesktopBridge();
  if (!bridge) return false;
  if (typeof bridge.setUpdateSettings === 'function') {
    try {
      const envelope = await bridge.setUpdateSettings(settings);
      return envelope?.status !== 'error';
    } catch {
      return false;
    }
  }
  const proxy = getDesktopApiProxy();
  if (!proxy) return false;
  try {
    const response = await proxy({
      path: '/__atlas/settings',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    return response.status >= 200 && response.status < 300;
  } catch {
    return false;
  }
}
