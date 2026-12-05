import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentMarkdown } from '../components/agent/AgentMarkdown';
import { exportToolActivity, exportProgress, exportReasoning } from './agentExportActivity';
import { strToU8, zipSync } from 'fflate';
import { formatLegacyAgentImageExport } from './agentConversationExport';

type Message = { role: 'user' | 'assistant'; text: string; images?: string[]; image_refs?: string[]; tools?: unknown };
type Image = { id: string; data_url: string };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Creates a self-contained offline HTML + relative images archive, never executing conversation content. */
export function buildAgentConversationZip(raw: unknown[], images?: Image[]): Uint8Array {
  const messages: Message[] = images === undefined
    ? JSON.parse(formatLegacyAgentImageExport(raw)).messages
    : raw as Message[]; // preview messages already validated by collectPreviewImageReferences
  const visible = raw.filter((m: any) => m && !m.streaming && !m.partial && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string') as Message[];
  const files: Record<string, Uint8Array> = {};
  const imageMap = new Map((images || []).map(image => [image.id, image.data_url]));
  let count = 0;
  const paths = new Map<string, string>();
  const entries = messages.map((message, index) => {
    const sources = message.image_refs ? message.image_refs.map(id => {
      const image = imageMap.get(id);
      if (!image) throw new Error('Image indisponible. Aucun fichier téléchargé.');
      return image;
    }) : message.images || [];
    const tags = sources.map(source => {
      const existing = paths.get(source);
      if (existing) return `<img src="${existing}" alt="Image enregistrée" loading="lazy">`;
      const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(source);
      if (!match) throw new Error('Image invalide. Aucun fichier téléchargé.');
      const decoded = atob(match[2]);
      if (decoded.length > 1_000_000 || btoa(decoded) !== match[2] || ++count > 20) throw new Error('Image invalide. Aucun fichier téléchargé.');
      const path = `images/image-${count}.${match[1] === 'jpeg' ? 'jpg' : match[1]}`;
      files[path] = Uint8Array.from(decoded, c => c.charCodeAt(0));
      paths.set(source, path);
      return `<img src="${path}" alt="Image enregistrée" loading="lazy">`;
    }).join('');
    const tools = exportToolActivity(visible[index]?.tools);
    const activity = tools.length ? `<ul>${tools.map(tool => `<li>${escapeHtml(tool.name.replace(/_/g, ' '))} — ${tool.ok === true ? 'Terminé' : tool.ok === false ? 'Échec' : 'État inconnu'}</li>`).join('')}</ul>` : '';
    const progress = exportProgress((visible[index] as any)?.progress);
    const reasoning = visible[index]?.role === 'assistant' ? exportReasoning((visible[index] as any)?.reasoning) : undefined;
    const labels = { preparing: 'Préparation de la réponse', tool_start: 'Outil démarré', tool_ok: 'Outil terminé', tool_error: 'Échec de l’outil', answer_start: 'Réponse commencée', completed: 'Réponse terminée' };
    const timeline = progress || activity || reasoning ? `<details><summary>Progression enregistrée</summary>${progress ? `<p>Effort demandé : ${escapeHtml(progress.requested_effort)} (le comportement dépend du modèle)</p><ol>${progress.events.map(event => `<li>${escapeHtml(labels[event.kind])}${event.name ? ` : ${escapeHtml(event.name.replace(/_/g, ' '))}` : ''} · ${(event.ms / 1000).toFixed(1)} s</li>`).join('')}</ol>` : ''}${activity}${reasoning ? `<p><strong>Raisonnement fourni par le modèle</strong> (peut être sensible ou inexact)</p><div style="white-space:pre-wrap" dir="auto">${escapeHtml(reasoning)}</div>` : ''}</details>` : '';
    const text = renderToStaticMarkup(createElement(AgentMarkdown, { text: message.text }));
    return `<article class="${message.role}" dir="auto"><strong>${message.role === 'user' ? 'Utilisateur' : 'Atlas Agent'}</strong>${timeline}<div class="text" dir="auto">${text}</div>${tags}</article>`;
  }).join('\n');
  files['viewer.js'] = strToU8(`'use strict';const form=document.querySelector('form');const input=document.querySelector('#search');const rows=[...document.querySelectorAll('article')];const status=document.querySelector('#status');function search(){const q=input.value.trim().toLocaleLowerCase();let shown=0;for(const row of rows){const match=!q||row.textContent.toLocaleLowerCase().includes(q);row.hidden=!match;if(match)shown++}status.textContent=shown+' / '+rows.length}form.addEventListener('submit',event=>{event.preventDefault();search()});input.addEventListener('input',search);`);
  files['conversation.html'] = strToU8(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; script-src 'self' file:"><title>Conversation Atlas Agent</title><style>body{font:16px system-ui;background:#f4f4f5;color:#18181b;max-width:800px;margin:40px auto;padding:0 16px}article{background:#fff;border:1px solid #e4e4e7;border-radius:16px;margin:16px 0;padding:16px}article[hidden]{display:none}.user{margin-inline-start:8%;background:#eeeef0}.text{overflow-wrap:anywhere;margin-top:8px}.text pre{overflow:auto}.text table{border-collapse:collapse}.text td,.text th{border:1px solid #ddd;padding:4px}img{display:block;max-width:100%;max-height:600px;margin-top:12px;border-radius:8px}input,button{font:inherit;padding:8px}details{margin-top:10px;color:#52525b}summary{cursor:pointer}</style></head><body><h1>Atlas Agent</h1><p>Copie privée non chiffrée de la conversation enregistrée. Les étapes et états de progression enregistrés sont inclus quand disponibles. Le raisonnement fourni par le modèle, lorsqu’il a été enregistré, est inclus et peut contenir des données sensibles.</p><form role="search"><label for="search">Rechercher dans la conversation</label> <input id="search" type="search" dir="auto"> <button type="submit">Rechercher</button> <span id="status" aria-live="polite"></span></form>${entries}<script src="viewer.js" defer></script></body></html>`);
  return zipSync(files, { level: 6 });
}
export function downloadAgentConversationZip(messages: unknown[], images?: Image[]): void {
  const bytes = buildAgentConversationZip(messages, images);
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }));
  try { const a = document.createElement('a'); a.href = url; a.download = 'atlas-agent-conversation.zip'; document.body.appendChild(a); try { a.click(); } finally { a.remove(); } }
  finally { window.setTimeout(() => URL.revokeObjectURL(url), 60_000); }
}
