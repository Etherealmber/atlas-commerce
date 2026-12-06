import { legacyReleaseInstant } from '../lib/releaseClock';

type Props = { publishedAt?: string; preparedAt?: string; noteDate: string; lang: string };

/** Publication time is authoritative; old notes have only a date, never a fabricated time. */
export default function ReleaseTimestamp({ publishedAt, preparedAt, noteDate, lang }: Props) {
  const locale = lang === 'ar' ? 'ar' : lang === 'en' ? 'en' : 'fr';
  const validInstant = (value?: string) => value && Number.isFinite(Date.parse(value)) ? value : undefined;
  const published = validInstant(publishedAt);
  const prepared = validInstant(preparedAt);
  const legacy = legacyReleaseInstant(noteDate);
  const value = published || prepared || legacy;
  if (!value) return <>{lang === 'en' ? 'Publication date unavailable' : lang === 'ar' ? 'تاريخ النشر غير متاح' : 'Date de publication indisponible'}</>;
  const date = new Date(value);
  const dateLabel = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
  const timeLabel = published || prepared ? ` · ${new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' }).format(date)} UTC` : '';
  const title = published
    ? (lang === 'en' ? 'GitHub publication date' : lang === 'ar' ? 'تاريخ النشر على GitHub' : 'Date de publication GitHub')
    : prepared
      ? (lang === 'en' ? 'Preparation date, not publication' : lang === 'ar' ? 'تاريخ التحضير، وليس النشر' : 'Date de préparation, non une date de publication')
      : (lang === 'en' ? 'Date from release notes; publication time unknown' : lang === 'ar' ? 'تاريخ ملاحظات الإصدار؛ وقت النشر غير معروف' : 'Date des notes de version ; heure de publication inconnue');
  return <time dateTime={published || prepared || value.slice(0, 10)} title={title}>{dateLabel}{timeLabel}</time>;
}
