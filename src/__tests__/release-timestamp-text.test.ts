import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ReleaseTimestamp from '../components/ReleaseTimestamp';

describe('release date text', () => {
  it('uses plain text with a tooltip, not a button', () => {
    const html = renderToStaticMarkup(createElement(ReleaseTimestamp, { preparedAt: new Date(2026, 9, 20, 6, 30).toISOString(), noteDate: '20 octobre 2026', lang: 'fr', now: new Date(2026, 9, 20, 12) }));
    expect(html).toContain('aujourd’hui');
    expect(html).toContain('<time');
    expect(html).toContain('title=');
    expect(html).not.toContain('<button');
    expect(html).toContain('préparation');
  });
  it('uses the owner-specified instant, not another GitHub timestamp', () => {
    const html = renderToStaticMarkup(createElement(ReleaseTimestamp, { noteDate: '9 décembre 2026', ownerPublishedAt: '2026-12-08T16:00:00Z', publishedAt: '2026-12-01T09:20:00Z', lang: 'en', now: new Date('2026-12-08T16:01:00Z') }));
    expect(html).toContain('2026-12-08T16:00:00Z');
    expect(html).toContain('Publication date');
    expect(html).not.toContain('2026-12-01T09:20:00Z');
  });
  it('does not invent a time for a date-only historical entry', () => {
    const html = renderToStaticMarkup(createElement(ReleaseTimestamp, { noteDate: '17 octobre 2026', lang: 'en', now: new Date(2026, 9, 20, 12) }));
    expect(html).toContain('3 days ago');
    expect(html).toContain('publication time unknown');
    expect(html).not.toContain('12:00');
  });
});
