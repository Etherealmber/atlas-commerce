import { AtlasLockup } from '../components/brand/AtlasLockup';
import { WelcomeCredits } from '../components/WelcomeCredits';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Compass, Boxes, ShoppingCart, BarChart3 } from 'lucide-react';
import DemoWelcomeOption from '../components/DemoWelcomeOption';
import { WelcomePreview } from '../components/WelcomePreview';
import { WelcomeThemePreview } from '../components/WelcomeThemePreview';
import { startDemoFromRealSession } from '../lib/demoSwitch';
import { WELCOME_FINAL_STEP, WELCOME_PREVIEW_START, WELCOME_STEP_COUNT, getWelcomePrefs, getWelcomeStep, isWelcomeCompleted, markWelcomeCompleted, saveWelcomePrefs, setWelcomeStep, type WelcomeDensity, type WelcomeTheme } from '../lib/welcome';
import { setDensity, setGlassEnabled } from '../lib/density';
import { restartOnboarding } from '../lib/onboarding';
import { APP_NAME, APP_VERSION } from '../version';
import './welcome-focused.css';

function applyThemeMode(mode: WelcomeTheme) {
  try { localStorage.setItem('atlas-theme', mode); } catch { /* storage unavailable */ }
  const resolved = mode === 'system' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : mode;
  document.documentElement.setAttribute('data-theme', resolved);
}

export default function Welcome() {
  const navigate = useNavigate();
  const [step, setStep] = useState(getWelcomeStep);
  const [prefs, setPrefs] = useState(getWelcomePrefs);
  const [leaving, setLeaving] = useState(false);
  const [demoSelected, setDemoSelected] = useState(false);
  const [demoError, setDemoError] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (isWelcomeCompleted()) navigate('/dashboard', { replace: true }); }, [navigate]);
  useEffect(() => { setWelcomeStep(step); stageRef.current?.scrollTo({ top: 0, behavior: 'instant' }); headingRef.current?.focus({ preventScroll: true }); }, [step]);
  useEffect(() => { applyThemeMode(prefs.theme); setDensity(prefs.density); setGlassEnabled(false); }, [prefs]);
  const go = (n: number) => setStep(Math.max(0, Math.min(WELCOME_FINAL_STEP, n)));
  const pickTheme = (theme: WelcomeTheme) => { setPrefs(saveWelcomePrefs({ theme })); applyThemeMode(theme); };
  const pickDensity = (density: WelcomeDensity) => { setPrefs(saveWelcomePrefs({ density })); setDensity(density); };
  const finish = useCallback(async () => {
    if (leaving) return;
    setLeaving(true); setDemoError('');
    if (demoSelected) {
      try { await startDemoFromRealSession('/dashboard'); }
      catch (error: any) { setDemoError(error?.message || 'Mode démo indisponible.'); setLeaving(false); return; }
    }
    applyThemeMode(prefs.theme); setDensity(prefs.density); setGlassEnabled(false);
    markWelcomeCompleted();
    restartOnboarding();
    if (demoSelected) window.location.assign('/dashboard'); else navigate('/dashboard', { replace: true });
  }, [leaving, navigate, prefs.density, prefs.theme, demoSelected]);
  return <div ref={stageRef} className="welcome-focused welcome-stage" data-step={step}>
    <header className="wf-header welcome-top-bar"><span className="wf-brand"><AtlasLockup markOnly height={20} label="" idle /> {APP_NAME} <small>v{APP_VERSION}</small></span><span className="wf-progress" aria-live="polite">Étape {step + 1} / {WELCOME_STEP_COUNT}</span><button type="button" className="wf-skip" disabled={leaving} onClick={finish}>Passer l’intro</button></header>
    <main className="wf-content" key={step}>
      {step === 0 && <section className="wf-intro"><p className="wf-kicker">Bienvenue sur Atlas Commerce</p><h1 ref={headingRef} tabIndex={-1}>Votre activité, plus simple.</h1><p>Stock, ventes et trésorerie réunis dans un espace clair, sur ordinateur et téléphone.</p><div className="wf-intro-cards"><span><Boxes size={20} /><b>Suivez votre stock</b></span><span><ShoppingCart size={20} /><b>Gérez vos ventes</b></span><span><BarChart3 size={20} /><b>Gardez une vue d’ensemble</b></span></div></section>}
      {step === 1 && <section><p className="wf-kicker">PERSONNALISEZ ATLAS</p><h1 ref={headingRef} tabIndex={-1}>Choisissez votre apparence</h1><p className="wf-sub">Vous pourrez modifier ces choix à tout moment.</p><div className="wf-themes" role="group" aria-label="Thème">
        {([{ id:'dark', label:'Sombre', hint:'Confort en faible lumière' }, { id:'light', label:'Clair', hint:'Net et lumineux' }, { id:'system', label:'Système', hint:'Suit votre appareil' }] as const).map(opt => <button key={opt.id} type="button" className="wf-theme" aria-pressed={prefs.theme === opt.id} onClick={() => pickTheme(opt.id)}><WelcomeThemePreview mode={opt.id} /><span className="wf-theme-label"><strong>{opt.label}</strong>{prefs.theme === opt.id && <span className="wf-selected"><Check size={13} /> Choisi</span>}</span><small>{opt.hint}</small></button>)}
      </div><div className="welcome-density-row wf-density"><div><strong>Densité de l’interface</strong><small>Plus d’espace ou plus de contenu à l’écran.</small></div><div className="wf-density-options" role="group" aria-label="Densité">{([{id:'comfortable', label:'Confortable'}, {id:'compact', label:'Compacte'}] as const).map(d => <button type="button" key={d.id} aria-pressed={prefs.density === d.id} onClick={() => pickDensity(d.id)}>{prefs.density === d.id && <Check size={14} />} {d.label}</button>)}</div></div></section>}
      {step === WELCOME_PREVIEW_START && <section><p className="wf-kicker">ESSAYEZ AVANT DE COMMENCER</p><h1 ref={headingRef} tabIndex={-1}>Découvrez votre espace</h1><p className="wf-sub">Explorez les pages avec des exemples fictifs, sans modifier vos données.</p><WelcomePreview /></section>}
      {step === WELCOME_FINAL_STEP && <section className="wf-ready"><p className="wf-kicker">TOUT EST PRÊT</p><h1 ref={headingRef} tabIndex={-1}>Bienvenue dans {APP_NAME}</h1><p className="wf-sub">Vous pouvez commencer à votre rythme.</p><div className="welcome-summary-bento wf-summary"><div className="wf-summary-chips"><span>Thème : <b>{prefs.theme === 'dark' ? 'Sombre' : prefs.theme === 'light' ? 'Clair' : 'Système'}</b></span><span>Densité : <b>{prefs.density === 'compact' ? 'Compacte' : 'Confortable'}</b></span></div><div className="welcome-tour-note wf-tour" role="note"><Compass size={18} /><span><strong>Visite rapide des modules</strong><small>Une visite facultative vous guide à l’ouverture, sans modifier vos données.</small></span></div></div><DemoWelcomeOption selected={demoSelected} onChange={setDemoSelected} busy={leaving} error={demoError} /><WelcomeCredits /></section>}
    </main>
    <footer className="wf-footer"><div><button type="button" className="wf-back" disabled={step === 0 || leaving} onClick={() => go(step - 1)}><ArrowLeft size={16} /> Retour</button><button type="button" className="wf-next" disabled={leaving} onClick={() => step === WELCOME_FINAL_STEP ? void finish() : go(step + 1)}>{step === WELCOME_FINAL_STEP ? (leaving ? 'Ouverture…' : 'Ouvrir Atlas') : 'Continuer'} <ArrowRight size={16} /></button></div></footer>
  </div>;
}
