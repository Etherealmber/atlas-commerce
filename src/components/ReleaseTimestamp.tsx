import { legacyReleaseInstant, releaseAge } from '../lib/releaseClock';

type Props = { publishedAt?: string; preparedAt?: string; publishedDateOnly?: boolean; noteDate: string; lang: string; now: Date };

/** Show a relative age; the hover/focus title never invents a publication time. */
export default function ReleaseTimestamp({ publishedAt, preparedAt, publishedDateOnly, noteDate, lang, now }: Props) {
  const locale = lang === 'ar' ? 'ar' : lang === 'en' ? 'en' : 'fr';
  const validInstant = (value?: string) => value && Number.isFinite(Date.parse(value)) ? value : undefined;
  const published = publishedDateOnly ? undefined : validInstant(publishedAt);
  const prepared = publishedDateOnly ? undefined : validInstant(preparedAt);
  const legacy = legacyReleaseInstant(noteDate);
  const value = published || prepared || legacy;
  if (!value) return <>{lang === 'en' ? 'Publication date unavailable' : lang === 'ar' ? 'تاريخ النشر غير متاح' : 'Date de publication indisponible'}</>;
  const date = new Date(value);
  const dateOnly = !published && !prepared;
  const dateLabel = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', ...(dateOnly ? { timeZone: 'UTC' } : {}) }).format(date);
  const timeLabel = published || prepared ? ` · ${new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).format(date)}` : '';
  const source = publishedDateOnly
    ? (lang === 'en' ? 'Publication date; time unknown' : lang === 'ar' ? 'تاريخ النشر؛ الوقت غير معروف' : 'Date de publication ; heure inconnue')
    : published
    ? (lang === 'en' ? 'GitHub publication date' : lang === 'ar' ? 'تاريخ النشر على GitHub' : 'Date de publication GitHub')
    : prepared
      ? (lang === 'en' ? 'Preparation date, not publication' : lang === 'ar' ? 'تاريخ التحضير، وليس النشر' : 'Date de préparation, non une date de publication')
      : (lang === 'en' ? 'Date from release notes; publication time unknown' : lang === 'ar' ? 'تاريخ ملاحظات الإصدار؛ وقت النشر غير معروف' : 'Date des notes de version ; heure de publication inconnue');
  // A date-only record supports day-level ages, but not an invented minute or hour.
  const dayDelta = Math.round((Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  const relative = published || prepared ? releaseAge(value, lang, now)?.label : new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(dayDelta, 'day');
  const title = `${dateLabel}${timeLabel} — ${source}`;
  return <time dateTime={published || prepared || value.slice(0, 10)} title={title} tabIndex={0}>{relative}</time>;
}
