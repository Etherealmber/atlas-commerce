import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ReleaseTimestamp from '../components/ReleaseTimestamp';

describe('release date text', () => {
  it('uses plain text with a tooltip, not a button', () => {
    const html = renderToStaticMarkup(createElement(ReleaseTimestamp, { preparedAt: '2026-10-20T06:30:00Z', noteDate: '20 octobre 2026', lang: 'fr', now: new Date('2026-10-20T12:00:00Z') }));
    expect(html).toContain('aujourd’hui');
    expect(html).toContain('<time');
    expect(html).toContain('title=');
    expect(html).not.toContain('<button');
    expect(html).toContain('préparation');
  });
  it('shows the owner-confirmed publication date without fabricating a time', () => {
    const today = renderToStaticMarkup(createElement(ReleaseTimestamp, { noteDate: '20 octobre 2026', publishedDateOnly: true, lang: 'en', now: new Date(2026, 9, 20, 12) }));
    const later = renderToStaticMarkup(createElement(ReleaseTimestamp, { noteDate: '20 octobre 2026', publishedDateOnly: true, lang: 'en', now: new Date(2026, 9, 23, 12) }));
    expect(today).toContain('today');
    expect(later).toContain('3 days ago');
    expect(today).toContain('Publication date; time unknown');
    expect(today).not.toContain('06:30');
  });
  it('does not invent a time for a date-only historical entry', () => {
    const html = renderToStaticMarkup(createElement(ReleaseTimestamp, { noteDate: '17 octobre 2026', lang: 'en', now: new Date('2026-10-20T12:00:00Z') }));
    expect(html).toContain('3 days ago');
    expect(html).toContain('publication time unknown');
    expect(html).not.toContain('12:00');
  });
});
