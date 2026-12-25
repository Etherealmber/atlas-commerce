// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WhatsNew from '../pages/WhatsNew';
import WhatsNewModal from '../components/WhatsNewModal';
import PhoneWhatsNew from '../mobile/PhoneWhatsNew';
import { invalidateGetCache } from '../lib/perf';
import {
  getSeenWhatsNewVersion, hasUnreadWhatsNew, markWhatsNewModalSeen,
  markWhatsNewSeen, shouldShowWhatsNewModal,
} from '../lib/whatsNew';

// DOM assertions only: bypass animation scheduling unsupported by happy-dom.
vi.mock('motion/react', async () => {
  const { createElement: element } = await import('react');
  const plain = (tag: string) => (props: Record<string, unknown>) => element(tag,
    Object.fromEntries(Object.entries(props).filter(([key]) => !['initial', 'animate', 'transition'].includes(key))));
  return { motion: { h1: plain('h1'), section: plain('section') } };
});
vi.mock('../auth', () => ({ isLoggedIn: () => false, getToken: () => null }));
// A build-only change must not affect the published notes or their seen markers.
vi.mock('../version', async (importOriginal) => ({
  ...await importOriginal<typeof import('../version')>(),
  APP_VERSION: '0.9.0-build.2', DISPLAY_VERSION: 'build-only-test',
}));

const SEEN = 'atlas-whats-new-seen';
const MODAL = 'atlas-whats-new-modal-seen';
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  // The public release cache is shared across components and tests.
  invalidateGetCache('public:github:release-times');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('unavailable', { status: 503 })));
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  invalidateGetCache('public:github:release-times');
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render(node: ReactNode, path = '/dashboard') {
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [path] }, node)));
  await act(async () => vi.advanceTimersByTime(950));
}

describe('published release notification state', () => {
  it('announces new notes to someone who has seen an older release', () => {
    localStorage.setItem(SEEN, '0.9.7');
    localStorage.setItem(MODAL, '0.9.7');
    expect(hasUnreadWhatsNew()).toBe(true);
    expect(shouldShowWhatsNewModal()).toBe(true);
  });
  it.each(['0.9.8', '0.9.8-beta'])('preserves an existing %s marker across build changes', (version) => {
    localStorage.setItem(SEEN, version);
    localStorage.setItem(MODAL, version);
    expect(hasUnreadWhatsNew()).toBe(false);
    expect(shouldShowWhatsNewModal()).toBe(false);
    markWhatsNewSeen();
    markWhatsNewModalSeen();
    expect(getSeenWhatsNewVersion()).toBe(version);
    expect(localStorage.getItem(MODAL)).toBe(version);
  });
  it('does not reopen a modal when the page-seen marker already covers the release', () => {
    localStorage.setItem(SEEN, '0.9.8-beta');
    expect(shouldShowWhatsNewModal()).toBe(false);
  });
  it('dismissing only the modal leaves the page unread badge intact', () => {
    markWhatsNewModalSeen();
    expect(shouldShowWhatsNewModal()).toBe(false);
    expect(hasUnreadWhatsNew()).toBe(true);
    expect(localStorage.getItem(MODAL)).toBe('0.9.8');
  });
  it('visiting the notes records the published version, not the build version', () => {
    markWhatsNewSeen();
    expect(localStorage.getItem(SEEN)).toBe('0.9.8');
    expect(localStorage.getItem(MODAL)).toBe('0.9.8');
    expect(hasUnreadWhatsNew()).toBe(false);
  });
  it('preserves newer seen markers when running an older build', () => {
    localStorage.setItem(SEEN, '0.10.0-beta');
    localStorage.setItem(MODAL, '0.10.0-beta');
    markWhatsNewSeen();
    expect(getSeenWhatsNewVersion()).toBe('0.10.0-beta');
    expect(shouldShowWhatsNewModal()).toBe(false);
  });
  it('does not let an unparseable marker silently hide the notes', () => {
    localStorage.setItem(SEEN, 'not-a-version');
    expect(hasUnreadWhatsNew()).toBe(true);
  });
  it('handles unavailable storage without crashing or opening a repeating modal', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    });
    expect(shouldShowWhatsNewModal()).toBe(false);
    expect(() => markWhatsNewSeen()).not.toThrow();
    expect(() => markWhatsNewModalSeen()).not.toThrow();
  });
});

describe('release page and popup content', () => {
  it('shows the 0.9.8 beta notes before older releases', async () => {
    await render(createElement(WhatsNew), '/whats-new');
    const releases = host.querySelectorAll('.wn-release');
    expect(releases[0].textContent).toContain('0.9.8');
    expect(releases[0].textContent).toContain('Barre flottante du haut');
    expect(releases[0].textContent).not.toContain('À venir');
    expect(releases[1].textContent).toContain('0.9.7');
    expect(releases[2].textContent).toContain('0.9.6');
    expect(releases[3].textContent).toContain('0.9.5');
    expect(releases[4].textContent).toContain('0.9.4');
    expect(releases[5].textContent).toContain('0.9.3');
    expect(releases[5].textContent).toContain('Navigation entre les pages réécrite');
    expect(releases[6].textContent).toContain('0.9.2');
    expect(releases[6].textContent).toContain('Interfaces de chargement harmonisées');
    expect(releases[7].textContent).toContain('0.9.1');
    expect(releases[7].textContent).toContain('Connexion desktop expérimentale');
    expect(releases[8].textContent).toContain('0.9.0');
    expect(releases[8].textContent).toContain('Cookies et données locales');
    expect(releases[9].textContent).toContain('0.8.9');
    expect(releases[9].textContent).toContain('API de suivi');
    expect(localStorage.getItem(SEEN)).toBe('0.9.8');
  });
  it('pairs popup title, date and bullets with the 0.9.8 beta release notes', async () => {
    await render(createElement(WhatsNewModal));
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Atlas Commerce 0.9.8');
    expect(dialog?.textContent).toContain('Barre flottante du haut');
    expect(dialog?.textContent).toContain('Rapports de la balance');
    expect(dialog?.textContent).not.toContain('build-only-test');
    expect(dialog?.textContent).not.toContain('API de suivi');
    expect(dialog?.querySelectorAll('li')).toHaveLength(3);
    const dismissButton = dialog?.querySelector<HTMLButtonElement>('button.secondary');
    if (!dismissButton) throw new Error('Missing release popup dismiss button');
    await act(async () => dismissButton.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(localStorage.getItem(MODAL)).toBe('0.9.8');
  });
  it('does not display the modal on the notes page itself', async () => {
    await render(createElement(WhatsNewModal), '/whats-new');
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe('release dates when GitHub is unavailable', () => {
  it('uses the owner-specified 0.9.8 publication instant when GitHub is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await render(createElement(WhatsNew), '/whats-new');
    const date = host.querySelector('.wn-release .wn-ver-date time');
    expect(date?.getAttribute('datetime')).toBe('2026-12-25T12:00:00Z');
    expect(date?.getAttribute('title')).toContain('Date de publication');
    expect(host.querySelector('.wn-release .wn-ver-date')?.textContent).not.toContain('indisponible');
  });
  it('uses the same owner-specified instant on the mobile release history', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await render(createElement(PhoneWhatsNew));
    const date = host.querySelector('.ph-release-card time');
    expect(date?.getAttribute('datetime')).toBe('2026-12-25T12:00:00Z');
    expect(date?.getAttribute('title')).toContain('Date de publication');
  });
  it('uses the same owner-specified instant in the popup', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await render(createElement(WhatsNewModal));
    const date = host.querySelector('[role="dialog"] time');
    expect(date?.getAttribute('datetime')).toBe('2026-12-25T12:00:00Z');
    expect(date?.getAttribute('title')).toContain('Date de publication');
  });
  it('uses the owner-specified 0.9.8 instant even if GitHub reports another timestamp', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([{ tag_name: 'v0.9.8-beta', published_at: '2026-12-26T20:00:00Z', draft: false }])));
    await render(createElement(WhatsNew), '/whats-new');
    const date = host.querySelector('#v-0\\.9\\.8 time');
    expect(date?.getAttribute('datetime')).toBe('2026-12-25T12:00:00Z');
    expect(date?.getAttribute('title')).toContain('Date de publication');
    expect(date?.closest('button')).toBeNull();
  });
  it('uses the owner-specified publication instant for 0.9.6 if GitHub reports another timestamp', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([{ tag_name: 'v0.9.6-beta', published_at: '2026-12-01T09:20:00Z', draft: false }])));
    await render(createElement(WhatsNew), '/whats-new');
    const date = host.querySelector('#v-0\\.9\\.6 time');
    expect(date?.getAttribute('datetime')).toBe('2026-12-08T16:00:00Z');
    expect(date?.getAttribute('title')).toContain('Date de publication');
    expect(date?.closest('button')).toBeNull();
  });
  it('shows absolute dates for older entries without inventing a publication time', async () => {
    await render(createElement(WhatsNew), '/whats-new');
    const date = host.querySelector('#v-0\\.9\\.5 time');
    expect(date?.getAttribute('datetime')).toBe('2026-12-01');
    expect(date?.getAttribute('title')).toContain('1 décembre 2026');
    expect(date?.textContent).not.toContain('2026');
    expect(date?.getAttribute('title')).toContain('heure de publication inconnue');
  });
  it('shows the same absolute dates on mobile', async () => {
    await render(createElement(PhoneWhatsNew));
    const times = host.querySelectorAll('.ph-release-card time');
    expect(times[3]?.getAttribute('title')).toContain('1 décembre 2026');
    expect(times[3]?.textContent).not.toContain('2026');
    expect(times[3]?.getAttribute('datetime')).toBe('2026-12-01');
  });

});
