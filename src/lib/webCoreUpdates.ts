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
import {
  WEB_CORE_RELEASE_MANIFEST_URL,
  parseWebCoreReleaseManifest,
  type WebCoreReleaseManifest,
} from './webCoreReleaseManifest';

export { WEB_CORE_RELEASE_MANIFEST_URL };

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

/** Fetch the stable public web-core release manifest. No token or cookie is sent. */
export async function fetchLatestWebCoreRelease(signal?: AbortSignal): Promise<WebCoreReleaseManifest | null> {
  try {
    const response = await fetch(WEB_CORE_RELEASE_MANIFEST_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'follow',
      signal,
    });
    if (!response.ok) return null;
    return parseWebCoreReleaseManifest(await response.json());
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
