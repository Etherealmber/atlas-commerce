import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveLoginErrorMessage } from '../lib/loginError';

const app = readFileSync('src/App.tsx', 'utf8');
const css = readFileSync('src/App.css', 'utf8');

describe('login lazy-loading experience', () => {
  it('uses an accessible login-card fallback instead of the public landing skeleton', () => {
    expect(app).toContain('function LoginLoadingFallback()');
    expect(app).toContain('fallback={<LoginLoadingFallback />}><Login />');
    expect(app).not.toMatch(/fallback={<PageSkeleton variant="landing" \/>}><Login \/>/);
    expect(app).toContain('aria-busy="true" aria-describedby="atlas-login-loading-label"');
    expect(css).toContain('.atlas-login-loading__card');
    expect(css).toContain('@media (max-width: 900px) {\n  .atlas-login-loading');
  });

  it('shows the demo loading status immediately and retries warm-up responses with a retry token', () => {
    const login = readFileSync('src/pages/Login.tsx', 'utf8');
    expect(login).toContain("setInfo(isDemoLogin ? 'Chargement du mode démo…' : '')");
    expect(login).toContain("const maxAttempts = isDemoLogin ? 4 : 1");
    expect(login).toContain('demo_retry_token');
    expect(login).toContain("res.status === 503 && data.code === 'DEMO_UNAVAILABLE'");
  });

  it('keeps server-side demo diagnostics visible instead of replacing them with the generic message', () => {
    const messages = {
      DEMO_UNAVAILABLE: 'Le mode démo est momentanément indisponible.',
      BAD_PASSWORD: 'Identifiant ou mot de passe incorrect.',
    };

    expect(resolveLoginErrorMessage('DEMO_UNAVAILABLE', 'La démo est indisponible sur ce déploiement.', messages, 'Échec.'))
      .toBe('La démo est indisponible sur ce déploiement.');
    expect(resolveLoginErrorMessage('DEMO_UNAVAILABLE', undefined, messages, 'Échec.'))
      .toBe(messages.DEMO_UNAVAILABLE);
    expect(resolveLoginErrorMessage('BAD_PASSWORD', 'Backend diagnostic', messages, 'Échec.'))
      .toBe(messages.BAD_PASSWORD);
  });
});
