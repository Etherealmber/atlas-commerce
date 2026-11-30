/** Product identity + version — all releases are beta until stable. */
export const APP_NAME = 'Atlas Commerce';
export const APP_TAGLINE = 'Stock · Caisse · Facturation';
export const APP_VERSION = '0.9.5-beta';
/* v0.7 — date toujours à jour (demande user) : date du jour UTC. */
export const APP_BUILD_DATE = '2026-11-27';
export const APP_CHANNEL = 'beta' as const;
/** Planned publication, not an assertion that this release has shipped. */
export const PLANNED_RELEASE_DATE = '2026-12-01';

export const APP_CREATOR = 'etherealmber';
export const APP_CREATOR_NAME = 'Etherealmber';
export const APP_TEAM = 'etherealmber';
export const APP_GITHUB = 'https://github.com/etherealmber';
export const APP_TEAM_GITHUB = 'https://github.com/etherealmber';
export const APP_INSTAGRAM = '';
export const APP_DESCRIPTION =
  'Logiciel de gestion stock, caisse et facturation pour commerces et entrepôts.';

/** Version publique courante. */
export const DISPLAY_VERSION = '0.9.4';
export const RELEASE_VISIBLE_CAP = '0.9.4';
/** Latest published notes; independent of build-only version bumps. */
export const WHATS_NEW_VERSION = '0.9.4';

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
