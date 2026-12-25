import { Plus as TriagePlus, X as TriageX } from 'lucide-react';
import { focusOverlayState } from '../lib/focusOverlay';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Heart } from 'lucide-react';
import { APP_CHANNEL, WHATS_NEW_VERSION } from '../version';
import { fetchGithubReleaseTimes } from '../lib/releaseClock';
import { useReleaseNow } from '../lib/useReleaseNow';
import ReleaseTimestamp from './ReleaseTimestamp';
import { useLang } from '../i18n/core';
import { RELEASES } from '../pages/WhatsNew';
import {
  shouldShowWhatsNewModal,
  markWhatsNewModalSeen,
  markWhatsNewSeen,
} from '../lib/whatsNew';
import { getContributorsForRelease } from '../lib/contributors';
import { isOnboardingPending, isPhoneOnboardingPending } from '../lib/onboarding';

const OTHER_POPUP = '.modal-overlay, .ac-lang-layer, .ac-user-dropdown, .ac-notif-panel, .ac-onboard-layer, .po-layer, .ph-modal-bg, [aria-modal="true"]';

/** Lightweight once-per-version intro modal (P3). */
export default function WhatsNewModal() {
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [times, setTimes] = useState<Record<string, string>>({});
  const lang = useLang();
  const clock = useReleaseNow();
  useEffect(() => { if (!open) return; let alive = true; void fetchGithubReleaseTimes().then(value => { if (alive) setTimes(value); }); return () => { alive = false; }; }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      markWhatsNewModalSeen();
      setOpen(false);
      try {
        window.dispatchEvent(new CustomEvent('atlas-whats-new-seen'));
      } catch { /* */ }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    if (
      location.pathname.startsWith('/whats-new') ||
      location.pathname.startsWith('/login') ||
      location.pathname.startsWith('/welcome')
    ) {
      setOpen(false);
      return;
    }
    // Never pop over the guided tour or another open popup (Langue, déconnexion,
    // assistant…): wait until they are closed, then show once.
    let t = 0;
    const tryOpen = () => {
      window.clearTimeout(t);
      t = window.setTimeout(() => {
        if (!shouldShowWhatsNewModal()) return;
        if (isOnboardingPending() || isPhoneOnboardingPending() || document.querySelector(OTHER_POPUP)) {
          tryOpen();
          return;
        }
        setOpen(true);
      }, 900);
    };
    tryOpen();
    return () => window.clearTimeout(t);
  }, [location.pathname]);

  const release = RELEASES.find((r) => r.version === WHATS_NEW_VERSION);
  if (!open || !release) return null;

  const githubTime = times[release.version];
  const dismiss = (goFull = false) => {
    markWhatsNewModalSeen();
    setOpen(false);
    try {
      window.dispatchEvent(new CustomEvent('atlas-whats-new-seen'));
    } catch { /* */ }
    if (goFull) {
      markWhatsNewSeen();
      navigate('/whats-new', { state: focusOverlayState(location) });
    }
  };

  return (
    <div className="whats-new-modal-backdrop" role="presentation" onClick={() => dismiss(false)}>
      <div
        className="whats-new-modal card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="whats-new-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="atlas-eyebrow" style={{ marginBottom: 6 }}>Mise à jour</p>
        <h2 id="whats-new-modal-title" style={{ margin: '0 0 8px', fontSize: '1.25rem' }}>
          Atlas Commerce {release.version}
        </h2>
        <p className="muted" style={{ margin: '0 0 16px', lineHeight: 1.45 }}>
          Canal <strong>{APP_CHANNEL}</strong> · <ReleaseTimestamp publishedAt={githubTime} preparedAt={release.preparedAt} ownerPublishedAt={release.ownerPublishedAt} noteDate={release.date} lang={lang} now={clock} />.
        </p>
        <ul className="whats-new-modal-bullets">
          {release.sections.flatMap((s) => s.items)
            .slice(0, 3)
            .map((it) => (
              <li key={it.id}>{it.text}</li>
            ))}
        </ul>
        <div className="wn-release-contributors" style={{ marginBottom: 14 }}>
          <span className="wn-contributors-label"><Heart size={13} strokeWidth={2.2} aria-hidden="true" /> Merci à</span>
          {getContributorsForRelease(release.version).map((c) => (
            <a
              key={c.login}
              href={c.url}
              target="_blank"
              rel="noreferrer noopener"
              className="wn-contributor-pill"
              title={`${c.name} (${c.handle})`}
            >
              {c.avatarUrl ? <img src={c.avatarUrl} alt="" width={20} height={20} className="wn-contributor-avatar" loading="lazy" decoding="async" /> : <span className="wn-contributor-fallback" aria-hidden="true">{c.name.slice(0, 1).toUpperCase()}</span>}
              <span className="wn-contributor-name">{c.handle}</span>
            </a>
          ))}
        </div>
        <div className="whats-new-modal-actions">
          <button type="button" className="secondary" onClick={() => dismiss(false)}><TriageX size={14} aria-hidden="true" />
            Plus tard
          </button>
          <button type="button" onClick={() => dismiss(true)}><TriagePlus size={14} aria-hidden="true" />
            Voir les nouveautés
          </button>
        </div>
      </div>
    </div>
  );
}
