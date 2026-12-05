import type { WelcomeTheme } from '../lib/welcome';

/** Decorative, fictional mini-interface; the surrounding button selects the theme. */
function MiniDashboard({ tone }: { tone: 'light' | 'dark' }) {
  return <span className={`welcome-theme-mock welcome-theme-mock--${tone}`}>
    <span className="welcome-theme-mock__sidebar"><b>◈</b><i /><i /><i /></span>
    <span className="welcome-theme-mock__content">
      <span className="welcome-theme-mock__header"><b>Tableau de bord</b><i /></span>
      <span className="welcome-theme-mock__cards"><span>Ventes<strong>12 450</strong></span><span>Produits<strong>128</strong></span></span>
      <span className="welcome-theme-mock__chart"><b>Activité</b><i /><i /><i /><i /><i /><i /></span>
    </span>
  </span>;
}

export function WelcomeThemePreview({ mode }: { mode: WelcomeTheme }) {
  return <span className={`welcome-pick-preview${mode === 'system' ? ' welcome-pick-preview--split' : ''}`} data-theme-preview={mode} aria-hidden="true">
    <MiniDashboard tone={mode === 'dark' ? 'dark' : 'light'} />
    {mode === 'system' && <span className="welcome-pick-preview-dark-half"><MiniDashboard tone="dark" /></span>}
  </span>;
}
