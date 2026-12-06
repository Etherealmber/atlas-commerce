import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { reportCrash } from '../../lib/crashReporter';

export type CatalogNamesValue = { fr: string; en: string; ar: string };
export const emptyCatalogNames = (): CatalogNamesValue => ({ fr: '', en: '', ar: '' });
const languages = ['fr', 'en', 'ar'] as const;
const languageLabels = { fr: 'français', en: 'anglais', ar: 'arabe' };

/** Suggestions are optional and never overwrite text entered by the user. */
export default function CatalogNames({ value, onChange, kind, disabled }: { value: CatalogNamesValue; onChange: (update: (previous: CatalogNamesValue) => CatalogNamesValue) => void; kind: 'category' | 'unit'; disabled: boolean }) {
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const suggest = async () => {
    const source = languages.find(lang => value[lang].trim());
    if (!source) { setError('Saisissez d’abord un nom.'); return; }
    const targets = languages.filter(lang => !value[lang].trim());
    if (!targets.length) { setError('Tous les noms sont déjà remplis.'); return; }
    setBusy(true); setError('');
    try {
      for (const [index, target] of targets.entries()) {
        if (!mounted.current) break;
        setProgress(`Traduction en ${languageLabels[target]}… (${index + 1}/${targets.length})`);
        const response = await api.translateCatalogNames({ language: source, target, name: value[source].trim() });
        const name = response.data?.name;
        if (response.data?.target !== target || typeof name !== 'string' || !name.trim() || name.length > 80 || Array.from(name).some(char => char.charCodeAt(0) < 32)) throw new Error('Réponse invalide');
        if (!mounted.current) break;
        onChange(previous => previous[target].trim() ? previous : { ...previous, [target]: name.trim() });
      }
      if (mounted.current) setProgress('Traductions proposées. Vérifiez-les avant d’enregistrer.');
    } catch (err: any) {
      // Report only the known server-side failure, never the name, upstream
      // response, or original error. Quota and client errors are not crashes.
      if (err?.code === 'TRANSLATION_UNAVAILABLE') {
        reportCrash(new Error('Catalog translation service unavailable'), {
          route: '/settings',
          componentStack: 'The catalog translation endpoint returned TRANSLATION_UNAVAILABLE. Check sanitized worker provider diagnostics.',
        });
      }
      if (mounted.current) {
        setProgress('');
        setError(err?.code === 'TRANSLATION_QUOTA' ? 'Limite de traduction atteinte. Réessayez plus tard ou saisissez les noms manuellement.' : 'Service de traduction indisponible. Réessayez plus tard ou saisissez les noms manuellement.');
      }
    } finally { if (mounted.current) setBusy(false); }
  };
  return <>
    <small>Au moins un nom est obligatoire.</small>
    {languages.map(lang => <div key={lang} className="catalog-language-field">
      <label htmlFor={`${kind}-name-${lang}`}>Nom en {languageLabels[lang]}</label>
      <input id={`${kind}-name-${lang}`} lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} maxLength={80} value={value[lang]} disabled={disabled || busy} onChange={e => { const next = e.target.value; setProgress(''); onChange(previous => ({ ...previous, [lang]: next })); }} />
    </div>)}
    <button type="button" className="secondary" disabled={disabled || busy} onClick={() => void suggest()}>{busy ? 'Traduction en cours…' : 'Proposer les traductions'}</button>
    {progress && <p role="status" aria-live="polite">{progress}</p>}
    <small>Le nom saisi est envoyé à MyMemory et, si nécessaire et configuré, à Google Traduction. Vérifiez les propositions avant d’enregistrer. Les champs déjà remplis ne sont pas remplacés.</small>
    {error && <p role="alert">{error}</p>}
  </>;
}
