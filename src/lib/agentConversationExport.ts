/** A plain-text copy of one saved server snapshot, not an account archive or image export. */
export type ExportMessage = { role: 'user' | 'assistant'; text: string; streaming?: boolean };

export function formatAgentConversation(messages: ExportMessage[]): string {
  const visible = messages.filter(m => !m.streaming && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string');
  if (!visible.some(m => m.role === 'user')) throw new Error('Aucune conversation à télécharger.');
  return [
    'Atlas Agent — copie texte de la conversation enregistrée sur le serveur',
    'Les pièces jointes, images, contexte interne et autres données du compte ne sont pas inclus.',
    'Les modifications locales non synchronisées ne sont pas incluses.',
    '',
    ...visible.map(m => `${m.role === 'user' ? 'Utilisateur' : 'Atlas Agent'} :\n${m.text}`),
    '',
  ].join('\n\n');
}

function downloadText(content: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  try {
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = filename;
    anchor.style.display = 'none'; document.body.appendChild(anchor);
    try { anchor.click(); } finally { anchor.remove(); }
  } finally {
    // Browsers may consume the object URL asynchronously after the click.
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

export function downloadAgentConversation(messages: ExportMessage[]): void {
  downloadText(formatAgentConversation(messages), 'atlas-agent-conversation.txt');
}

/** A bounded set of recent saved snapshots, not a complete account export. */
export function formatRecentAgentConversations(threads: Array<{ title: string; messages: ExportMessage[] }>): string {
  if (!threads.length || threads.length > 20) throw new Error('Aucune conversation récente à télécharger.');
  return [
    'Atlas Agent — texte des conversations récentes enregistrées sur le serveur (20 maximum)',
    'Cette copie ne contient pas nécessairement toutes les conversations et ne constitue pas une sauvegarde complète du compte.',
    ...threads.map((thread, index) => `\n===== ${index + 1}. ${thread.title.replace(/[\r\n]+/g, ' ').slice(0, 100)} =====\n\n${formatAgentConversation(thread.messages)}`),
  ].join('\n\n');
}

export function downloadRecentAgentConversations(threads: Array<{ title: string; messages: ExportMessage[] }>): void {
  downloadText(formatRecentAgentConversations(threads), 'atlas-agent-conversations-recentes.txt');
}
