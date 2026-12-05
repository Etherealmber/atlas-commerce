import { useState } from 'react';

type Clarification = { question: string; options: string[] };
/** Accept the explicit protocol and a whole-response JSON clarification, never arbitrary embedded JSON. */
export function parseClarification(text: string): { text: string; question: Clarification | null } {
  // The server appends a source footer after the model's answer. Keep it visible.
  const footerMatch = /\n\n(Sources web (?:\(liens fournis par la recherche\) :\n[\s\S]*|: aucun lien fourni par la recherche\.))$/.exec(text);
  const footer = footerMatch?.[1] || '';
  const content = footerMatch ? text.slice(0, footerMatch.index) : text;
  const match = /(?:^|\n)```atlas-clarification\s*\n([\s\S]*?)\n```\s*$/i.exec(content);
  const trimmed = content.trim();
  const jsonFence = /^```json\s*\n([\s\S]*?)\n```\s*$/i.exec(trimmed);
  const payload = match ? match[1] : jsonFence ? jsonFence[1] : trimmed.startsWith('{') && trimmed.endsWith('}') ? trimmed : '';
  if (!payload || payload.length > 2000) return { text, question: null };
  try {
    const data = JSON.parse(payload);
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(key => key !== 'question' && key !== 'options') || typeof data.question !== 'string' || !data.question.trim() || data.question.length > 240) return { text, question: null };
    // A plain question needs no form: the user can answer in the composer.
    if (!match && data.options === undefined) return { text: [data.question.trim(), footer].filter(Boolean).join('\n\n'), question: null };
    if (!Array.isArray(data.options) || data.options.length < 2 || data.options.length > 4 || data.options.some((v: unknown) => typeof v !== 'string' || !v.trim() || v.length > 120) || new Set(data.options.map((v: string) => v.trim())).size !== data.options.length) return { text, question: null };
    return { text: [match ? content.slice(0, match.index).trim() : '', footer].filter(Boolean).join('\n\n'), question: { question: data.question.trim(), options: data.options.map((v: string) => v.trim()) } };
  } catch { return { text, question: null }; }
}
/** Text equivalent for copy and speech; unrecognized responses are preserved. */
export function clarificationText(text: string): string {
  const parsed = parseClarification(text);
  return parsed.question ? [parsed.text, parsed.question.question, ...parsed.question.options.map(option => `- ${option}`)].filter(Boolean).join('\n') : parsed.text;
}
/** Avoid flashing an unfinished protocol payload while it streams; failures remain visible. */
export function isStreamingClarification(text: string): boolean {
  return /^\s*(?:```(?:atlas-clarification|json)\b|\{\s*"question"\s*:)/i.test(text);
}
export function AgentClarification({ question, disabled, onSubmit }: { question: Clarification; disabled: boolean; onSubmit: (answer: string) => void }) {
  const [choice, setChoice] = useState('');
  const [other, setOther] = useState('');
  const [sent, setSent] = useState(false);
  const answer = choice === '__other__' ? other.trim() : choice;
  return <form className="agent-clarification" onSubmit={event => { event.preventDefault(); if (!answer || disabled || sent) return; setSent(true); onSubmit(answer); }}>
    <fieldset disabled={disabled || sent}><legend dir="auto" data-no-i18n>{question.question}</legend>
      {question.options.map(option => <label key={option}><input type="radio" name="choice" checked={choice === option} onChange={() => setChoice(option)} /> <span dir="auto" data-no-i18n>{option}</span></label>)}
      <label><input type="radio" name="choice" checked={choice === '__other__'} onChange={() => setChoice('__other__')} /><span>Autre réponse</span></label>
      {choice === '__other__' && <input aria-label="Autre réponse" maxLength={300} value={other} onChange={event => setOther(event.target.value)} />}
      <button type="submit" disabled={!answer}>{sent ? 'Envoyé' : 'Envoyer la réponse'}</button>
    </fieldset>
  </form>;
}
