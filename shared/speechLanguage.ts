/** Conservative language identification for speech; uncertain text is not sent to a provider. */
export function detectSpeechLanguage(raw: unknown): 'fr' | 'en' | 'ar' | null {
  const text = String(raw ?? '').replace(/```[\s\S]*?```/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  const arabic = (text.match(/[\u0621-\u064a]/gi) || []).length;
  const latin = (text.match(/[A-Za-zÀ-ÿ]/g) || []).length;
  if (arabic > 2 && arabic >= latin * 0.2) return 'ar';
  if (latin < 3) return null;
  const fr = (text.match(/\b(?:bonjour|bonsoir|merci|oui|non|avec|dans|pour|vous|nous|votre|les|des|une|est|sont|par|pas|sur|le|la|un|du|prêt|réponse)\b/giu) || []).length + (text.match(/[éèêëàâîïôûùçœ]/gi) || []).length;
  const en = (text.match(/\b(?:hello|hi|thanks|thank|yes|no|the|and|you|your|with|this|that|is|are|for|from|have|ready|please|can|will|stock)\b/gi) || []).length;
  if (fr > en && fr >= 1) return 'fr';
  if (en > fr && en >= 1) return 'en';
  return null;
}
