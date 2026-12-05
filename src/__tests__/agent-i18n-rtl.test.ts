// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { installI18n, retranslateAll, setLang, translate } from '../i18n';
import { AgentMarkdown } from '../components/agent/AgentMarkdown';

installI18n();
afterEach(() => { setLang('fr'); document.body.innerHTML = ''; });

it('localizes Agent controls and the complete ZIP warning in English and Arabic', () => {
  const warning = 'Le ZIP est non chiffré et peut contenir vos messages, images et raisonnements enregistrés. Après téléchargement, toute personne ayant le fichier peut l’ouvrir sans connexion. Téléchargez-le uniquement sur un appareil de confiance et gardez-le privé.';
  expect(translate('Options et pièces jointes', 'en')).toBe('Options and attachments');
  expect(translate('Options et pièces jointes', 'ar')).toBe('الخيارات والمرفقات');
  expect(translate(warning, 'en')).toContain('without signing in');
  expect(translate(warning, 'ar')).toContain('دون تسجيل الدخول');
  expect(translate(warning, 'fr')).toBe(warning);
});

it('switches direction and labels without translating conversation content or losing input', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement('div', null,
      createElement('button', { title: 'Options et pièces jointes' }, 'Nouvelle conversation'),
      createElement('textarea', { dir: 'auto', defaultValue: 'مرحبا 123' }),
      createElement(AgentMarkdown, { text: 'Nouvelle conversation' }),
      createElement('span', { 'data-no-i18n': true, dir: 'auto' }, 'Nouvelle conversation'),
    )));
    setLang('ar'); retranslateAll(); await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.documentElement.dir).toBe('rtl');
    expect(host.querySelector('button')?.textContent).toBe('محادثة جديدة');
    expect(host.querySelector('button')?.title).toBe('الخيارات والمرفقات');
    expect(host.querySelector('.agent-markdown')?.textContent).toBe('Nouvelle conversation');
    expect(host.querySelector('span')?.textContent).toBe('Nouvelle conversation');
    expect(host.querySelector('textarea')?.value).toBe('مرحبا 123');
    setLang('en'); retranslateAll(); await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.documentElement.dir).toBe('ltr');
    expect(host.querySelector('button')?.textContent).toBe('New conversation');
    expect(host.querySelector('textarea')?.value).toBe('مرحبا 123');
  } finally { await act(async () => root.unmount()); host.remove(); }
});
