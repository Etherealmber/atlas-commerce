/**
 * Release eligibility gate for versioned web-core GitHub Releases.
 *
 * A release may only be published from a successful main verification run or
 * an explicit manual dispatch on main. Pull requests and failed/cancelled runs
 * never publish.
 */
import { readFileSync } from 'node:fs';

export const WEB_CORE_RELEASE_REPO = 'Etherealmber/atlas-commerce';
export const WEB_CORE_WHATS_NEW_URL = 'https://stock.afmarbre.com/whats-new';

/** Each version gets its own GitHub Release tag (for example v0.9.8-beta). */
export function webCoreReleaseTag(version) {
  const normalized = String(version || '').trim().replace(/^v/i, '');
  if (!/^\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?$/.test(normalized)) {
    throw new Error(`Invalid web-core release version: ${version || '(empty)'}`);
  }
  return `v${normalized}`;
}

/** Alpha and RC versions publish as GitHub prereleases; beta versions stay normal releases. */
export function webCoreReleaseChannel(version) {
  const normalized = String(version || '').trim().replace(/^v/i, '');
  return /-(?:alpha|rc)(?:[.-]|$)/i.test(normalized) ? 'prerelease' : 'release';
}

const SHA_RE = /^[a-f0-9]{40}$/i;

export function isWebCoreReleaseEligible(eventName, event = {}) {
  if (eventName === 'workflow_dispatch') {
    const ref = String(event?.ref || '');
    return ref === 'refs/heads/main';
  }
  if (eventName === 'workflow_run') {
    const run = event?.workflow_run;
    if (!run || typeof run !== 'object') return false;
    return run.conclusion === 'success'
      && run.event === 'push'
      && run.head_branch === 'main'
      && SHA_RE.test(String(run.head_sha || ''));
  }
  return false;
}

export function releaseCommitShaFromEvent(eventName, event = {}, fallbackSha = '') {
  if (eventName === 'workflow_run') {
    return String(event?.workflow_run?.head_sha || '');
  }
  if (eventName === 'workflow_dispatch') {
    return String(event?.sha || fallbackSha || '');
  }
  return '';
}

function main() {
  const eventName = String(process.env.GITHUB_EVENT_NAME || '');
  const eventPath = String(process.env.GITHUB_EVENT_PATH || '');
  let event = {};
  if (eventPath) {
    try {
      event = JSON.parse(readFileSync(eventPath, 'utf8'));
    } catch {
      console.error('Unable to read the GitHub event payload.');
      process.exit(1);
    }
  }
  const ref = String(process.env.GITHUB_REF || event.ref || '');
  const eligible = isWebCoreReleaseEligible(eventName, { ...event, ref });
  if (!eligible) {
    console.error(`Web-core release refused for event ${eventName} on ${ref || 'unknown ref'}.`);
    process.exit(1);
  }
  const sha = releaseCommitShaFromEvent(eventName, event, process.env.GITHUB_SHA || '');
  if (!SHA_RE.test(sha)) {
    console.error('Web-core release refused: missing or invalid commit SHA.');
    process.exit(1);
  }
  console.log(`Web-core release eligible for ${sha}.`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  main();
}
