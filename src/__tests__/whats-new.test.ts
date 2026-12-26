import { describe, expect, it } from 'vitest';

import { RELEASES, UPCOMING_RELEASE_094, UPCOMING_RELEASE_095, UPCOMING_RELEASE_096, UPCOMING_RELEASE_097, UPCOMING_RELEASE_098 } from '../pages/WhatsNew';
import { buildDicts } from '../i18n';
import { REPO_CONTRIBUTORS, getContributorsForRelease } from '../lib/contributors';
import { APP_VERSION, DISPLAY_VERSION, PLANNED_RELEASE_DATE, RELEASE_VISIBLE_CAP, WHATS_NEW_VERSION, semverAtMost } from '../version';

/**
 * v0.7 — the public changelog must never lose an entry, and 0.7.0-beta must
 * exist (APP_VERSION is 0.7.0-beta while the page used to stop at 0.6.6-beta,
 * so the "Nouveautés" badge pointed at an empty section).
 */
describe('WhatsNew releases', () => {
  it('records the 0.9.8 beta release notes first with their publication instant', () => {
    expect(RELEASES[0]).toBe(UPCOMING_RELEASE_098);
    expect(UPCOMING_RELEASE_098.version).toBe('0.9.8');
    expect(UPCOMING_RELEASE_098.date).toBe('25 décembre 2026');
    expect(UPCOMING_RELEASE_098.ownerPublishedAt).toBe('2026-12-25T12:00:00Z');
    expect(UPCOMING_RELEASE_098.preparedAt).toBeUndefined();
    const items = UPCOMING_RELEASE_098.sections.flatMap(section => section.items);
    const notes = items.map(item => item.text).join(' ');
    for (const topic of ['Barre flottante du haut', 'trois points', 'Rapports de la balance', 'infobulles']) expect(notes).toContain(topic);
    const dicts = buildDicts();
    for (const item of items) { expect(dicts.en[item.text]).toBeTruthy(); expect(dicts.ar[item.text]).toBeTruthy(); }
  });

  it('records the owner-specified 0.9.7 publication instant with its local calendar date', () => {
    expect(RELEASES[1]).toBe(UPCOMING_RELEASE_097);
    expect(UPCOMING_RELEASE_097.version).toBe('0.9.7');
    expect(UPCOMING_RELEASE_097.date).toBe('16 décembre 2026');
    expect(UPCOMING_RELEASE_097.ownerPublishedAt).toBe('2026-12-15T16:00:00Z');
    expect(UPCOMING_RELEASE_097.preparedAt).toBeUndefined();
    const items = UPCOMING_RELEASE_097.sections.flatMap(section => section.items);
    const notes = items.map(item => item.text).join(' ');
    for (const topic of ['Actions rapides', 'barre latérale réduite', 'Thème sombre', 'Diagnostic Upstash', 'zones de sécurité']) expect(notes).toContain(topic);
    const dicts = buildDicts();
    for (const item of items) { expect(dicts.en[item.text]).toBeTruthy(); expect(dicts.ar[item.text]).toBeTruthy(); }
  });

  it('records the owner-specified China publication instant for 0.9.6', () => {
    expect(RELEASES[2]).toBe(UPCOMING_RELEASE_096);
    expect(UPCOMING_RELEASE_096.date).toBe('9 décembre 2026');
    expect(UPCOMING_RELEASE_096.ownerPublishedAt).toBe('2026-12-08T16:00:00Z');
    expect(UPCOMING_RELEASE_096.preparedAt).toBeUndefined();
    const notes = UPCOMING_RELEASE_096.sections.flatMap(section => section.items).map(item => item.text).join(' ');
    for (const topic of ['Navigation bureau', 'brouillons', 'connexion par QR', 'polices', 'restauration', 'schéma']) expect(notes.toLowerCase()).toContain(topic.toLowerCase());
  });
  it('publishes translated 0.9.5 notes', () => {
    expect(UPCOMING_RELEASE_095.date).toBe('1 décembre 2026');
    expect(RELEASES[3]).toBe(UPCOMING_RELEASE_095);
    const dicts = buildDicts();
    for (const item of UPCOMING_RELEASE_095.sections.flatMap(s => s.items)) { expect(dicts.en[item.text]).toBeTruthy(); expect(dicts.ar[item.text]).toBeTruthy(); }
  });

  it('includes the 0.9.4 release notes', () => {
    expect(RELEASES[4]).toBe(UPCOMING_RELEASE_094);
    expect(UPCOMING_RELEASE_094.date).toBe('27 novembre 2026');
    const dicts = buildDicts();
    for (const item of UPCOMING_RELEASE_094.sections.flatMap((section) => section.items)) {
      expect(dicts.ar[item.text], item.id).toBeTruthy();
      expect(dicts.en[item.text], item.id).toBeTruthy();
    }
  });

  it('translates all release entries into Arabic and English', () => {
    const dicts = buildDicts();
    for (const release of RELEASES) {
      for (const item of release.sections.flatMap((section) => section.items)) {
        expect(dicts.ar[item.text], `${release.version}: ${item.id} Arabic`).toBeTruthy();
        expect(dicts.en[item.text], `${release.version}: ${item.id} English`).toBeTruthy();
      }
    }
  });

  it('publishes 0.9.3 and retains the unchanged 0.9.2, 0.9.1 and 0.9.0 notes', () => {
    expect(DISPLAY_VERSION).toBe('0.9.8');
    expect(RELEASE_VISIBLE_CAP).toBe('0.9.8');
    expect(APP_VERSION).toBe('0.9.9-alpha.2');
    expect(PLANNED_RELEASE_DATE).toBe('2026-10-20');
    expect(RELEASES[0].version).toBe('0.9.8');
    expect(WHATS_NEW_VERSION).toBe(RELEASES[0].version);
    expect(RELEASES[5].date).toBe('25 novembre 2026');
    expect(JSON.stringify(RELEASES[0])).not.toMatch(/cloudflare|google|microsoft|flclash/i);
    const ids093 = RELEASES[5].sections.flatMap((s) => s.items).map((i) => i.id);
    expect(new Set(ids093).size).toBe(ids093.length);
    const text093 = RELEASES[5].sections.flatMap((s) => s.items).map((i) => i.text).join(' ');
    for (const detail of ['Répartition des charges', 'jours déclarés CNSS', 'Rester connecté', '30 jours maximum', 'Navigation entre les pages réécrite', 'vrais boutons arrondis', 'squelette éditorial']) expect(text093).toContain(detail);
    const old092 = RELEASES.find((r) => r.version === '0.9.2')!;
    expect(old092.date).toBe('24 novembre 2026');
    expect(old092.sections.flatMap((s) => s.items).map((i) => i.id)).toEqual(['092i1', '092i2', '092i3', '092i4', '092n1', '092n2', '092n3', '092f1', '092f2', '092f3', '092f4']);
    const old091 = RELEASES.find(r => r.version === '0.9.1')!;
    expect(old091.date).toBe('22 novembre 2026');
    expect(old091.sections[0].items.map(i => i.id)).toEqual(['091f1', '091f2', '091f3']);
    const old090 = RELEASES.find(r => r.version === '0.9.0')!;
    expect(old090.date).toBe('19 novembre 2026');
    const ids = old090.sections.flatMap((s) => s.items).map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeLessThanOrEqual(20);
    expect(ids).toContain('090i9');
    expect(ids).toContain('090i10');
    expect(JSON.stringify(RELEASES[0])).not.toMatch(/flclash/i);
    const additions = old090.sections[0].items;
    expect(additions.every((item) => item.platforms?.includes('web'))).toBe(true);
    const addedText = additions.map((item) => item.text).join(' ');
    for (const detail of ['Accueil mobile et balance', 'Navigation mobile', 'Paramètres mobiles', 'Nouveautés mobiles', 'Rapports mobiles', 'Produits sur mobile et PC', 'deux étapes']) expect(addedText).toContain(detail);
    const currentText = old090.sections.flatMap((section) => section.items).map((item) => item.text).join(' ');
    for (const detail of ['solde, stock, créances, dettes, employés, balance âgée et TVA', 'tickets signés', '30 minutes', 'sans JavaScript', 'impression multipage', 'échecs de génération', 'sans archivage immuable']) expect(currentText).toContain(detail);
    for (const detail of ['découverte v2 expérimentaux', 'QR contenant seulement une référence temporaire', 'PKCE S256', 'échange atomique à usage unique', 'limites persistantes par IP et compte', 'passkeys Windows restent indisponibles', 'desktop v1 restent inchangés']) expect(currentText).toContain(detail);
    for (const detail of ['contrôles serveur renforcés', 'sans créer de paiement', 'historique de paiements', 'isolation entre entreprises partageant une base n’est pas garantie', 'avant déploiement']) expect(currentText).toContain(detail);
    const r089 = RELEASES.find((r) => r.version === '0.8.9')!;
    expect(r089.sections.flatMap((s) => s.items).map((i) => i.id)).toEqual(['089s1', '089s2', '089s3', '089s4', '089s5', '089s6', '089s7']);
    expect(r089.sections.flatMap((s) => s.items).find((i) => i.id === '089s5')?.text).toContain('WebP');
    expect(r089.sections.flatMap((s) => s.items).find((i) => i.id === '089s6')?.text).toContain('Préférences Android');
    expect(r089.date).toBe('15 novembre 2026');
    const oldRelease = RELEASES.find((r) => r.version === '0.8.5')!;
    expect(oldRelease.sections.flatMap((s) => s.items).map((i) => i.id)).toEqual(['085s1', '085s2', '085s3', '085s4', '085s5']);
    const text = oldRelease.sections.flatMap((s) => s.items).map((i) => i.text).join(' ');
    expect(text).toContain('Réplication globale D1');
    expect(text).toContain('first-primary');
    expect(text).toContain('requireBizMutator');
    expect(text).toContain('données sensibles');
    expect(text).toContain('IPv4 et IPv6');
    const r081 = RELEASES.find((r) => r.version === '0.8.1')!;
    expect(r081.sections.flatMap((s) => s.items).map((i) => i.id)).toEqual(['081s1', '081s2', '081s4', '081s5', '081s6', '081s3']);
    const previous = RELEASES.find((r) => r.version === '0.8.0')!;
    expect(previous.sections.flatMap((s) => s.items).map((i) => i.id)).toEqual(['080s1', '080s2', '080s4', '080s3']);
    for (const release of RELEASES) expect(semverAtMost(release.version, DISPLAY_VERSION)).toBe(true);
  });

  it('keeps the published 0.7.9 additions', () => {
    const release = RELEASES.find((r) => r.version === '0.7.9')!;
    expect(release.date).toBe('5 novembre 2026');
    const items = release.sections.flatMap((s) => s.items);
    expect(items.map((i) => i.id)).toEqual(['079s1', '079s2', '079s3', '079s4', '079s5']);
    const texts = items.map((i) => i.text).join(' ');
    for (const detail of ['push', 'approbation ou refus', 'streaming', 'Support et Hébergement', '7 tests']) {
      expect(texts).toContain(detail);
    }
    for (const entry of RELEASES) {
      expect(semverAtMost(entry.version, DISPLAY_VERSION)).toBe(true);
    }
  });

  it('the public log merges everything after 0.7.2 under 0.7.5 (bump 0.7.2 -> 0.7.5, no .3/.4)', () => {
    // v0.7.5 — groupes internes *-beta fusionnés sous la release publique 0.7.5.
    expect(RELEASES.find((r) => r.version === '0.7.5')).toBeDefined();
    expect(semverAtMost(RELEASES[0].version, RELEASE_VISIBLE_CAP)).toBe(true);
    const versions = RELEASES.map((r) => r.version);
    for (const hidden of ['0.7.3-beta', '0.7.4-beta', '0.7.5-beta', '0.7.6-beta', '0.7.7-beta']) {
      expect(versions).not.toContain(hidden);
    }
    // v0.7.9 — directive : aucune version entre 0.7.5 et 0.7.9 dans le journal.
    for (const between of ['0.7.6', '0.7.7', '0.7.8']) {
      expect(versions).not.toContain(between);
    }
    // v0.7.5 — release publique condensée en résumés thématiques courts.
    const topItems = RELEASES.find((r) => r.version === '0.7.5')!.sections.flatMap((s) => s.items);
    expect(topItems.length).toBeLessThanOrEqual(12);
    const topIds = topItems.map((i) => i.id);
    expect(topIds).toContain('075s1'); // comptes : reprise sans OTP + bascule
    expect(topIds).toContain('075s10'); // correctifs groupés
    for (const item of topItems) {
      expect(item.platforms?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('0.7.0-beta keeps the 0.7 batch', () => {
    const r07 = RELEASES.find((r) => r.version === '0.7.0-beta');
    expect(r07).toBeDefined();
    const texts = (r07 as any).sections.flatMap((s: any) => s.items.map((i: any) => i.text)).join(' ');
    expect(texts).toContain('response_language');
    expect(texts).toContain('APP_UPDATE_REQUIRED');
    expect(texts).toContain('sans compte');
    expect(texts).toContain('Accept-Language');
    expect(texts).toContain('FCM');
    expect(texts).toContain('assetlinks');
    expect(texts).toContain('reçu PDF');
  });

  it('every release keeps a unique version and valid items', () => {
    const versions = RELEASES.map((r) => r.version);
    expect(new Set(versions).size).toBe(versions.length);
    for (const release of RELEASES) {
      expect(release.date.length).toBeGreaterThan(4);
      expect(release.sections.length).toBeGreaterThan(0);
      for (const section of release.sections) {
        expect(['features', 'improvements', 'fixes', 'breaking']).toContain(section.kind);
        for (const item of section.items) {
          expect(item.id.length).toBeGreaterThan(0);
          expect(item.text.length).toBeGreaterThan(10);
        }
      }
    }
  });

  it('0.7.0-beta covers web, android, desktop and server scopes', () => {
    const r07 = RELEASES.find((r) => r.version === '0.7.0-beta') as any;
    const items = r07.sections.flatMap((s: any) => s.items) as any[];
    const plats = new Set(items.flatMap((i) => i.platforms || []));
    for (const p of ['web', 'android', 'desktop', 'server']) {
      expect(plats.has(p)).toBe(true);
    }
    const texts = items.map((i) => i.text).join(' ');
    expect(texts).toContain('RTL');
    expect(texts).toContain('GitHub Releases');
  });

  it('platform badges stay within the allowlist, item ids are unique', () => {
    const ids: string[] = [];
    for (const release of RELEASES) {
      for (const section of release.sections) {
        for (const item of section.items as any[]) {
          ids.push(item.id);
          expect((item.platforms || []).length).toBeGreaterThan(0);
          for (const pl of item.platforms || []) {
            expect(['web', 'android', 'desktop', 'server']).toContain(pl);
          }
        }
      }
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('no historical release was removed', () => {
    const versions = RELEASES.map((r) => r.version);
    for (const kept of [
      '0.6.6-beta', '0.6.5-beta', '0.6.4-beta', '0.6.3-beta', '0.6.2-beta', '0.6.1-beta',
      '0.5.9-beta', '0.5.8-beta', '0.5.7-beta', '0.5.6-beta', '0.5.5-beta', '0.5.4-beta',
      '0.5.3-beta', '0.5.2-beta', '0.5.1-beta', '0.5.0-beta', '0.4.9-beta', '0.4.8-beta',
      '0.4.7-beta', '0.4.6-beta',
    ]) {
      expect(versions).toContain(kept);
    }
  });

  it('includes 0.9.1 UI polish, image lightbox, and runtime hardening additions without altering the release date', () => {
    const r091 = RELEASES.find((r) => r.version === '0.9.1')!;
    expect(r091.version).toBe('0.9.1');
    expect(r091.date).toBe('22 novembre 2026');
    const items = r091.sections.flatMap((s) => s.items);
    const ids = items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ['091ui10', '091ui11', '091ui12', '091c4']) {
      expect(ids).toContain(id);
    }
    expect(REPO_CONTRIBUTORS.length).toBeGreaterThan(0);
    expect(getContributorsForRelease('0.9.1').length).toBeGreaterThan(0);
  });
});
