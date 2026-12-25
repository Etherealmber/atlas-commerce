/** Product identity + version — all releases are beta until stable. */
export const APP_NAME = 'Atlas Commerce';
export const APP_TAGLINE = 'Stock · Caisse · Facturation';
export const APP_VERSION = '0.9.9-alpha.1';
/* v0.7 — date toujours à jour (demande user) : date du jour UTC. */
export const APP_BUILD_DATE = '2026-12-25';
/** Owner-specified 0.9.6 publication: midnight in China. */
export const RELEASE_096_PUBLISHED_AT = '2026-12-08T16:00:00Z';
/** Owner-specified 0.9.7 publication: midnight in China (UTC+8). */
export const RELEASE_097_PUBLISHED_AT = '2026-12-15T16:00:00Z';
export const RELEASE_097_NOTES_DATE = '16 décembre 2026';
/** 0.9.8 beta publication instant. */
export const RELEASE_098_PUBLISHED_AT = '2026-12-25T12:00:00Z';
export const RELEASE_098_NOTES_DATE = '25 décembre 2026';
export const APP_CHANNEL = 'beta' as const;
/** Legacy planning date retained for compatibility; current release instants use explicit metadata below. */
export const PLANNED_RELEASE_DATE = '2026-10-20';

export const APP_CREATOR = 'etherealmber';
export const APP_CREATOR_NAME = 'Etherealmber';
export const APP_TEAM = 'etherealmber';
export const APP_GITHUB = 'https://github.com/etherealmber';
export const APP_TEAM_GITHUB = 'https://github.com/etherealmber';
export const APP_INSTAGRAM = '';
export const APP_DESCRIPTION =
  'Logiciel de gestion stock, caisse et facturation pour commerces et entrepôts.';

/** Version publique courante. */
export const DISPLAY_VERSION = '0.9.8';
export const RELEASE_VISIBLE_CAP = '0.9.8';
/** Current beta notes; independent of build-only version bumps. */
export const WHATS_NEW_VERSION = '0.9.8';

/** true si `v` (ex. « 0.7.2 », « 0.7.6-beta ») est ≤ `cap` en semver simplifié. */
export function semverAtMost(v: string, cap: string): boolean {
  const parse = (x: string): number[] =>
    (x.match(/(\d+)\.(\d+)\.(\d+)/) || []).slice(1, 4).map(Number);
  const a = parse(v);
  const b = parse(cap);
  if (a.length < 3 || b.length < 3) return true;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return true;
}
