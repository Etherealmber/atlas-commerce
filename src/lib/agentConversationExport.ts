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

/** Legacy R2 snapshots can contain inline images. The resulting JSON is plaintext. */
export function formatLegacyAgentImageExport(messages: unknown[]): string {
  if (!Array.isArray(messages) || messages.length > 500) throw new Error('Conversation invalide. Aucun fichier téléchargé.');
  let count = 0; let total = 0;
  const clean = messages.filter((m: any) => m && !m.streaming && !m.partial && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string').map((m: any) => {
    if (m.text.length > 1_500_000) throw new Error('Conversation trop volumineuse. Aucun fichier téléchargé.');
    const images: string[] = [];
    if (m.images != null) {
      if (!Array.isArray(m.images) || m.images.length > 4) throw new Error('Images invalides. Aucun fichier téléchargé.');
      for (const image of m.images) {
        if (typeof image !== 'string') throw new Error('Image invalide. Aucun fichier téléchargé.');
        const match = /^data:image\/(?:png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(image);
        if (!match || match[1].length > Math.ceil(1_000_000 / 3) * 4) throw new Error('Image invalide ou trop volumineuse. Aucun fichier téléchargé.');
        let bytes: string;
        try { bytes = atob(match[1]); } catch { throw new Error('Image invalide. Aucun fichier téléchargé.'); }
        if (bytes.length > 1_000_000 || btoa(bytes) !== match[1]) throw new Error('Image invalide. Aucun fichier téléchargé.');
        count++; total += bytes.length;
        if (count > 20 || total > 10_000_000) throw new Error('Trop d’images. Aucun fichier téléchargé.');
        images.push(image);
      }
    }
    return { role: m.role, text: m.text, ...(images.length ? { images } : {}) };
  });
  if (!clean.some(m => m.role === 'user')) throw new Error('Aucune conversation à télécharger.');
  return JSON.stringify({ format: 'atlas-agent-legacy-inline-images-v1', notice: 'Fichier non chiffré : texte et images incluses en clair. Ne contient pas les autres données du compte, les pièces jointes non enregistrées, les images externes ou les modifications locales non synchronisées.', messages: clean }, null, 2);
}

export function downloadLegacyAgentImageExport(messages: unknown[]): void {
  const content = formatLegacyAgentImageExport(messages);
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json;charset=utf-8' }));
  try {
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'atlas-agent-conversation-images.json';
    anchor.style.display = 'none'; document.body.appendChild(anchor);
    try { anchor.click(); } finally { anchor.remove(); }
  } finally { window.setTimeout(() => URL.revokeObjectURL(url), 60_000); }
}

/** Preview-only JSON download: plaintext; never claim a complete archive. */
export function downloadPreviewAgentImageExport(payload: { messages: Array<{ role: 'user' | 'assistant'; text: string; image_refs?: string[] }>; images: Array<{ id: string; data_url: string }> }): void {
  const body = JSON.stringify({ format: 'atlas-agent-preview-images-v1', notice: 'Fichier non chiffré : texte et images en clair. Copie partielle, sans autres données du compte ni modifications locales non synchronisées.', ...payload }, null, 2);
  const url = URL.createObjectURL(new Blob([body], { type: 'application/json;charset=utf-8' }));
  try {
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'atlas-agent-preview-images.json'; anchor.style.display = 'none'; document.body.appendChild(anchor);
    try { anchor.click(); } finally { anchor.remove(); }
  } finally { window.setTimeout(() => URL.revokeObjectURL(url), 60_000); }
}
