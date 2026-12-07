import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { AuditRequestDetails } from '../components/audit/AuditRequestDetails';

describe('audit request details', () => {
  it('shows only recorded data and does not invent device or privacy information', () => {
    const html = renderToStaticMarkup(createElement(AuditRequestDetails, { kind: 'api', row: { ip: '192.0.2.1', country: 'JP', city: 'Tokyo', as_org: 'Example ISP', ua: 'Example UA' } }));
    expect(html).toContain('Example ISP');
    expect(html).toContain('Example UA');
    expect(html).toContain('<bdi dir="ltr" translate="no">192.0.2.1</bdi>');
    expect(html).toContain('<details class="audit-missing-details">');
    expect(html).toContain('Informations non enregistrées');
    expect(html).toContain('Navigation privée');
    expect(html).toContain('Non disponible');
    expect(html).not.toContain('China Standard Time');
    expect(html).not.toContain('Intel(R)');
  });
  it('renders recorded client-reported context without pretending unsupported fields are known', () => {
    const html = renderToStaticMarkup(createElement(AuditRequestDetails, { kind: 'api', row: { device_context: { language: 'fr-FR', timezone: 'Africa/Casablanca', orientation: 'portrait', theme: 'dark', touch: false } } }));
    expect(html).toContain('Africa/Casablanca'); expect(html).toContain('fr-FR');
    expect(html).toContain('déclarées par le navigateur'); expect(html).toContain('Navigation privée');
  });
  it('shows request-time context on new audit entries without claiming it came from an IP lookup', () => {
    const html = renderToStaticMarkup(createElement(AuditRequestDetails, { kind: 'audit', row: { country: 'JP', city: 'Tokyo', ua: 'Browser A', device_context: { language: 'ja', timezone: 'Asia/Tokyo' } } }));
    expect(html).toContain('Tokyo'); expect(html).toContain('Browser A'); expect(html).toContain('Asia/Tokyo');
    expect(html).not.toContain('dernier appel API');
  });
  it('discloses that the audit IP location is from a later API lookup', () => {
    const html = renderToStaticMarkup(createElement(AuditRequestDetails, { kind: 'audit', row: { geo: { country: 'MA' } } }));
    expect(html).toContain('dernier appel API');
  });
});

it('shows the server correlation ID when present, without fabricating one for older rows', () => {
  const trace = 'a3dc008a-7cb5-4c34-aa8f-bfa8a82d7ca7';
  const html = renderToStaticMarkup(createElement(AuditRequestDetails, { kind: 'audit', row: { journal_trace_id: trace } }));
  expect(html).toContain('ID de corrélation interne');
  expect(html).toContain(trace);
});
