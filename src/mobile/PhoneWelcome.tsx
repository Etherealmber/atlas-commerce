import { AtlasLockup } from '../components/brand/AtlasLockup';
import { WelcomeCredits } from '../components/WelcomeCredits';
import DemoWelcomeOption from '../components/DemoWelcomeOption';
import { startDemoFromRealSession } from '../lib/demoSwitch';
import { WelcomePreview } from '../components/WelcomePreview';
/**
 * v0.9.3 — Guide de bienvenue « mobile web » (téléphones et écrans ≤ 900 px).
 *
 * Distinct du guide bureau :
 * 4 écrans plein format pensés pour le pouce — gros boutons en bas, balayage
 * gauche / droite, zones sûres iOS/Android, thème clair / sombre / système.
 *
 *   0. Bonjour            — accueil personnalisé
 *   1. Thème              — Clair / Sombre / Système (appliqué immédiatement)
 *   2. Aperçu interactif  — fonctions mobiles fictives
 *   3. Prêt                — récapitulatif + visite guidée facultative
 *
 * Terminer → markWelcomeCompleted() + restartPhoneOnboarding() (étape 1) → /m, où
 * PhoneOnboarding lance la visite mobile. Le mode démo reste facultatif.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Compass, Monitor, Moon, Sparkles, Sun } from 'lucide-react';
import { getDisplayName, getUsername } from '../auth';
import { getTheme, setTheme, type ThemeChoice } from '../theme';
import { isWelcomeCompleted, markWelcomeCompleted, saveWelcomePrefs } from '../lib/welcome';
import { finishPhoneOnboarding, restartPhoneOnboarding } from '../lib/onboarding';
import { APP_NAME, APP_VERSION } from '../version';
import './phone-welcome.css';

export const PHONE_WELCOME_STEP_KEY = 'atlas_phone_welcome_step';
const PHONE_LAYOUT_KEY = 'atlas_phone_welcome_layout';

export const PHONE_WELCOME_STEPS = ['hello', 'theme', 'preview', 'ready'] as const;
const LAST = PHONE_WELCOME_STEPS.length - 1;

function readStep(): number {
  try {
    const n = Number(sessionStorage.getItem(PHONE_WELCOME_STEP_KEY));
    if (!Number.isFinite(n) || n < 0) return 0;
    if (sessionStorage.getItem(PHONE_LAYOUT_KEY) !== 'focused-v2') return n <= 1 ? Math.floor(n) : n <= 3 ? 2 : LAST;
    return Math.min(LAST, Math.floor(n));
  } catch {
    return 0;
  }
}

function firstName(): string {
  const name = (getDisplayName() || getUsername() || '').trim();
  return name.split(/\s+/)[0] || '';
}

const THEMES: { id: ThemeChoice; label: string; hint: string; icon: typeof Sun }[] = [
  { id: 'light', label: 'Clair', hint: 'Surfaces blanches, idéal en journée', icon: Sun },
  { id: 'dark', label: 'Sombre', hint: 'Charbon neutre, repose les yeux', icon: Moon },
  { id: 'system', label: 'Système', hint: 'Suit le réglage du téléphone', icon: Monitor },
];

export default function PhoneWelcome() {
  const navigate = useNavigate();
  const [step, setStep] = useState(readStep);
  const [theme, setThemeState] = useState<ThemeChoice>(() => getTheme());
  const [leaving, setLeaving] = useState(false);
  const [demoSelected, setDemoSelected] = useState(false);
  const [demoError, setDemoError] = useState('');
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const swipe = useRef<{ x: number; y: number; id: number } | null>(null);
  const name = firstName();

  useEffect(() => {
    if (isWelcomeCompleted()) navigate('/m', { replace: true });
  }, [navigate]);

  useEffect(() => {
    try { sessionStorage.setItem(PHONE_WELCOME_STEP_KEY, String(step)); sessionStorage.setItem(PHONE_LAYOUT_KEY, 'focused-v2'); } catch { /* */ }
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  const go = useCallback((n: number) => setStep(Math.max(0, Math.min(LAST, n))), []);

  const pickTheme = (t: ThemeChoice) => {
    setThemeState(t);
    setTheme(t);
    saveWelcomePrefs({ theme: t });
  };

  const finish = useCallback(async (withTour: boolean) => {
    if (leaving) return;
    setLeaving(true); setDemoError('');
    if (demoSelected) { try { await startDemoFromRealSession('/m'); } catch (error: any) { setDemoError(error?.message || 'Mode démo indisponible.'); setLeaving(false); return; } }
    markWelcomeCompleted();
    if (withTour) restartPhoneOnboarding();
    else finishPhoneOnboarding();
    try { sessionStorage.removeItem(PHONE_WELCOME_STEP_KEY); sessionStorage.removeItem(PHONE_LAYOUT_KEY); } catch { /* */ }
    window.setTimeout(() => { if (demoSelected) window.location.assign('/m'); else navigate('/m', { replace: true }); }, 220);
  }, [leaving, navigate, demoSelected]);

  // Swipe left / right outside interactive controls.
  const onPointerDown = (e: ReactPointerEvent) => {
    if ((e.target as HTMLElement).closest('button, a, input, .wp-demo')) return;
    swipe.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };
  const onPointerUp = (e: ReactPointerEvent) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.abs(dx) < 60 || Math.abs(dy) > 50) return;
    go(dx < 0 ? step + 1 : step - 1);
  };

  const themeLabel = THEMES.find((t) => t.id === theme)?.label || 'Système';

  return (
    <div
      className={`pw-stage${leaving ? ' is-leaving' : ''}`}
      data-step={PHONE_WELCOME_STEPS[step]}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
    >
      <header className="pw-top">
        <span className="pw-brand"><AtlasLockup markOnly height={20} label="" idle />{APP_NAME}</span>
        <div className="pw-dots" role="progressbar" aria-label="Progression du guide" aria-valuemin={1} aria-valuemax={LAST + 1} aria-valuenow={step + 1}>
          {PHONE_WELCOME_STEPS.map((id, i) => <i key={id} className={i === step ? 'is-active' : i < step ? 'is-done' : ''} />)}
        </div>
        {step < LAST ? (
          <button type="button" className="pw-skip" onClick={() => finish(false)}>Passer</button>
        ) : <span className="pw-skip-spacer" aria-hidden="true" />}
      </header>

      <main className="pw-body" key={step}>
        {step === 0 && (
          <section className="pw-panel pw-hello">
            <div className="pw-mark" aria-hidden="true"><Sparkles size={30} strokeWidth={1.8} /></div>
            <h1 ref={headingRef} tabIndex={-1}>{name ? `Bonjour, ${name}` : 'Bonjour'}</h1>
            <p className="pw-lead">Atlas Commerce dans votre poche : scanner, vendre et suivre votre stock, où que vous soyez.</p>
            <ul className="pw-chips" aria-label="En bref">
              <li>Synchronisé avec le bureau</li>
              <li>Fonctionne hors ligne</li>
              <li>v{APP_VERSION}</li>
            </ul>
          </section>
        )}

        {step === 1 && (
          <section className="pw-panel">
            <p className="pw-kicker">Apparence</p>
            <h1 ref={headingRef} tabIndex={-1}>Choisissez votre thème</h1>
            <p className="pw-lead">Modifiable à tout moment dans Profil → Réglages.</p>
            <div className="pw-themes" role="radiogroup" aria-label="Thème">
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={theme === t.id}
                  className={`pw-theme${theme === t.id ? ' is-on' : ''}`}
                  data-theme-toggle
                  onClick={() => pickTheme(t.id)}
                >
                  <span className={`pw-theme-swatch pw-theme-swatch--${t.id}`} aria-hidden="true"><i /><i /><i /></span>
                  <span className="pw-theme-txt"><strong><t.icon size={15} aria-hidden="true" /> {t.label}</strong><small>{t.hint}</small></span>
                  <span className="pw-theme-check" aria-hidden="true">{theme === t.id ? <Check size={15} strokeWidth={2.6} /> : null}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {step === 2 && (
          <section className="pw-panel pw-panel--preview">
            <p className="pw-kicker">Aperçu interactif</p>
            <h1 ref={headingRef} tabIndex={-1}>Découvrez votre espace</h1>
            <p className="pw-lead">Explorez librement avec des exemples fictifs.</p>
            <WelcomePreview phone />
          </section>
        )}

        {step === 3 && (
          <section className="pw-panel pw-ready">
            <div className="pw-mark pw-mark--ok" aria-hidden="true"><Check size={30} strokeWidth={2.2} /></div>
            <h1 ref={headingRef} tabIndex={-1}>Tout est prêt</h1>
            <p className="pw-lead">Thème : <strong>{themeLabel}</strong>. Vos choix sont enregistrés sur ce téléphone.</p>
            <div className="pw-tour-note" role="note">
              <span className="pw-tour-ico" aria-hidden="true"><Compass size={18} strokeWidth={2} /></span>
              <span>
                <strong>Visite guidée mobile</strong>
                <small>Une visite facultative vous guide à l’ouverture, sans modifier vos données.</small>
              </span>
            </div>
            <DemoWelcomeOption selected={demoSelected} onChange={setDemoSelected} busy={leaving} error={demoError} />
            <WelcomeCredits />
            <button type="button" className="pw-skip-tour" disabled={leaving} onClick={() => finish(false)}>Ouvrir sans la visite</button>
          </section>
        )}
      </main>

      <footer className="pw-foot">
        <button type="button" className="pw-btn pw-btn--ghost" disabled={step === 0 || leaving} onClick={() => go(step - 1)} aria-label="Étape précédente">
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
        {step < LAST ? (
          <button type="button" className="pw-btn pw-btn--primary" onClick={() => go(step + 1)}>
            {step === 0 ? 'Commencer' : 'Continuer'} <ArrowRight size={18} aria-hidden="true" />
          </button>
        ) : (
          <button type="button" className="pw-btn pw-btn--primary" disabled={leaving} onClick={() => finish(true)}>
            Ouvrir Atlas <ArrowRight size={18} aria-hidden="true" />
          </button>
        )}
      </footer>
    </div>
  );
}
