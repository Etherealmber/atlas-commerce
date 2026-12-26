import { dedupedGet } from './perf';
import { isStrictOfflineMode } from './offlineMode';

/** GitHub publication instants are UTC; Intl formats in the device timezone. */
export function releaseAge(iso: string, lang: string, now = new Date()): { label: string; title: string } | null {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return null;
  const locale = lang === 'ar' ? 'ar' : lang === 'en' ? 'en' : 'fr';
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const days = Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  let label: string;
  const until = date.getTime() - now.getTime();
  if (days === 0 && until > 0) {
    label = until < 3600000 ? relative.format(Math.ceil(until / 60000), 'minute') : relative.format(Math.ceil(until / 3600000), 'hour');
  } else if (days === 0) label = relative.format(0, 'day');
  else if (Math.abs(days) <= 1) label = relative.format(days, 'day');
  else if (Math.abs(days) < 30) label = relative.format(days, 'day');
  else if (Math.abs(days) < 365) label = relative.format(Math.trunc(days / 30), 'month');
  else label = relative.format(Math.trunc(days / 365), 'year');
  const title = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' }).format(date);
  return { label, title };
}

/** Historic notes contain dates only; noon UTC is an approximate placeholder. */
export function legacyReleaseInstant(date: string): string | null {
  const months = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const match = /^(\d{1,2}) ([^ ]+) (\d{4})$/.exec(date);
  if (!match) return null;
  const month = months.indexOf(match[2]);
  if (month < 0) return null;
  return new Date(Date.UTC(Number(match[3]), month, Number(match[1]), 12)).toISOString();
}

class PartialReleasesError extends Error {
  constructor(readonly times: Record<string, string>) { super('Releases unavailable'); }
}

export async function fetchGithubReleaseTimes(): Promise<Record<string, string>> {
  if (isStrictOfflineMode()) return {};
  try {
    return await dedupedGet('public:github:release-times', async () => {
      const times: Record<string, string> = {};
      try {
      for (let page = 1; page <= 3; page++) {
        const response = await fetch(`https://api.github.com/repos/Etherealmber/atlas-commerce/releases?per_page=100&page=${page}`, { headers: { Accept: 'application/vnd.github+json' } });
        if (!response.ok) throw new Error('Releases unavailable');
        const releases: unknown = await response.json();
        if (!Array.isArray(releases)) throw new Error('Invalid releases response');
        for (const release of releases) {
          if (release?.draft || typeof release?.tag_name !== 'string' || typeof release?.published_at !== 'string') continue;
          const version = release.tag_name.replace(/^v/i, '').replace(/-beta(?:[.-].*)?$/i, '');
          if (/^\d+\.\d+\.\d+$/.test(version) && Number.isFinite(Date.parse(release.published_at)) && !times[version]) times[version] = release.published_at;
        }
        if (releases.length < 100) break;
      }
      return times;
      } catch { throw new PartialReleasesError(times); }
    }, 300_000);
  } catch (error) { return error instanceof PartialReleasesError ? error.times : {}; /* failures are not cached; a later visit can retry */ }
}
