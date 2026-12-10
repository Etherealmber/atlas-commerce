import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';

export type CatalogNamesValue = { fr: string; en: string; ar: string };
export const emptyCatalogNames = (): CatalogNamesValue => ({ fr: '', en: '', ar: '' });
const languages = ['fr', 'en', 'ar'] as const;
const languageLabels = { fr: 'français', en: 'anglais', ar: 'arabe' };
const fallbackNotice = 'Traduction indisponible : le nom source a été conservé. Vérifiez les champs avant d’enregistrer.';

/** Suggestions are optional and never overwrite text entered by the user. */
export default function CatalogNames({ value, onChange, kind, disabled }: { value: CatalogNamesValue; onChange: (update: (previous: CatalogNamesValue) => CatalogNamesValue) => void; kind: 'category' | 'unit'; disabled: boolean }) {
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [fallbackFields, setFallbackFields] = useState<Partial<Record<(typeof languages)[number], string>>>({});
  const hasSourceFallback = languages.some(lang => fallbackFields[lang] !== undefined && value[lang].trim() === fallbackFields[lang]);
  useEffect(() => {
    setFallbackFields(current => {
      let changed = false;
      const next = { ...current };
      for (const lang of languages) {
        if (next[lang] !== undefined && value[lang].trim() !== next[lang]) {
          delete next[lang];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [value.fr, value.en, value.ar]);
  const suggest = async () => {
    const source = languages.find(lang => value[lang].trim());
    if (!source) { setError('Saisissez d’abord un nom.'); return; }
    const targets = languages.filter(lang => !value[lang].trim());
    if (!targets.length) { setError('Tous les noms sont déjà remplis.'); return; }
    setBusy(true); setError('');
    try {
      let usedFallback = false;
      for (const [index, target] of targets.entries()) {
        if (!mounted.current) break;
        setProgress(`Traduction en ${languageLabels[target]}… (${index + 1}/${targets.length})`);
        const response = await api.translateCatalogNames({ language: source, target, name: value[source].trim() });
        const name = response.data?.name;
        if (response.data?.target !== target || typeof name !== 'string' || !name.trim() || name.length > 80 || Array.from(name).some(char => char.charCodeAt(0) < 32)) throw new Error('Réponse invalide');
        const isFallback = response.data?.fallback === true;
        if (isFallback) usedFallback = true;
        if (!mounted.current) break;
        if (isFallback && !value[target].trim()) setFallbackFields(current => ({ ...current, [target]: name.trim() }));
        onChange(previous => previous[target].trim() ? previous : { ...previous, [target]: name.trim() });
      }
      if (mounted.current) setProgress(usedFallback ? '' : 'Traductions proposées. Vérifiez-les avant d’enregistrer.');
    } catch (err: any) {
      // Older Workers can still return TRANSLATION_UNAVAILABLE; keep this optional suggestion non-fatal.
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
      <input id={`${kind}-name-${lang}`} lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} maxLength={80} value={value[lang]} disabled={disabled || busy} onChange={e => { const next = e.target.value; setProgress(''); setFallbackFields(current => { if (current[lang] === undefined) return current; const fields = { ...current }; delete fields[lang]; return fields; }); onChange(previous => ({ ...previous, [lang]: next })); }} />
    </div>)}
    <button type="button" className="secondary" disabled={disabled || busy} onClick={() => void suggest()}>{busy ? 'Traduction en cours…' : 'Proposer les traductions'}</button>
    {hasSourceFallback && <p role="status" aria-live="polite">{fallbackNotice}</p>}
    {progress && <p role="status" aria-live="polite">{progress}</p>}
    <small>Le nom saisi est envoyé à MyMemory. Si le service est indisponible, le nom source est conservé; aucune traduction payante n’est appelée. Vérifiez les propositions avant d’enregistrer. Les champs déjà remplis ne sont pas remplacés.</small>
    {error && <p role="alert">{error}</p>}
  </>;
}
