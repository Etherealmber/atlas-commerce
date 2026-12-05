import { strToU8, unzipSync, zipSync } from 'fflate';
import { buildAgentConversationZip } from './agentConversationZip';
import { collectPreviewImageReferences, preparePreviewImageExport } from './agentPreviewImageExport';

type Client = {
  listAgentThreads: () => Promise<{ data: Array<{id:string;title:string}>; meta?: {storage?:string;unreadable_count?:number;pending_count?:number} }>;
  getAgentThread: (id:string) => Promise<{ data?: {messages?:unknown}; meta?: {storage?:string;version?:string|null;empty?:boolean} }>;
  getAgentPreviewImage: (threadId:string, imageId:string) => Promise<{data?:{data_url?:unknown}}>;
};
/** Recent server conversations only, built in memory. No local drafts or other account data. */
export async function buildAgentDataArchive(client: Client, sameSession: () => boolean): Promise<{bytes:Uint8Array;omitted:number;conversations:number}> {
  const check = () => { if (!sameSession()) throw new Error('La session a changé. Aucun fichier téléchargé.'); };
  check(); const listing = await client.listAgentThreads(); check();
  const storage = listing.meta?.storage;
  if (!['supabase', 'supabase-preview'].includes(storage || '') || !Array.isArray(listing.data) || listing.data.length > 20 || listing.meta?.unreadable_count || listing.meta?.pending_count) throw new Error('Historique incomplet ou indisponible. Aucun fichier téléchargé.');
  const files: Record<string, Uint8Array> = {};
  let omitted=0, conversations=0, total=0;
  for (const thread of listing.data) {
    if (!thread || typeof thread.id !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(thread.id) || thread.id === '.' || thread.id === '..') throw new Error('Liste de conversations invalide. Aucun fichier téléchargé.');
    check(); const detail = await client.getAgentThread(thread.id); check();
    if (!detail.meta || detail.meta.storage !== storage || detail.meta.empty || typeof detail.meta.version !== 'string' || !detail.meta.version || !Array.isArray(detail.data?.messages)) throw new Error('Une conversation est indisponible. Aucun fichier téléchargé.');
    const original = detail.data.messages;
    let parsed: ReturnType<typeof collectPreviewImageReferences>;
    let images: Array<{id:string;data_url:string}> = [];
    try {
      parsed = collectPreviewImageReferences(original, true);
      if (parsed.ids.length) images = (await preparePreviewImageExport(client, thread.id, detail.meta.version, parsed.ids, sameSession, storage as 'supabase'|'supabase-preview')).images;
    } catch {
      check();
      // A reference limit or missing image must not silently claim a complete archive.
      parsed = collectPreviewImageReferences(original.map((m:any) => m && typeof m === 'object' ? {...m, image_refs:undefined} : m), true);
      omitted++;
      const current = await client.getAgentThread(thread.id); check();
      if (!current.meta || current.meta.storage !== storage || current.meta.empty || current.meta.version !== detail.meta.version) throw new Error('Une conversation a changé. Aucun fichier téléchargé.');
    }
    const current = await client.getAgentThread(thread.id); check();
    if (!current.meta || current.meta.storage !== storage || current.meta.empty || current.meta.version !== detail.meta.version) throw new Error('Une conversation a changé. Aucun fichier téléchargé.');
    const archive = unzipSync(buildAgentConversationZip(parsed.messages, images));
    const folder = `conversation-${++conversations}`;
    for (const [name, data] of Object.entries(archive)) { total += data.byteLength; if (total > 30_000_000) throw new Error('Archive trop volumineuse. Aucun fichier téléchargé.'); files[`${folder}/${name}`] = data; }
    const json = strToU8(JSON.stringify({title:typeof thread.title === 'string' ? thread.title.slice(0,100) : '',messages:parsed.messages}, null, 2));
    total += json.byteLength; if (total > 30_000_000) throw new Error('Archive trop volumineuse. Aucun fichier téléchargé.');
    files[`${folder}/messages.json`] = json;
  }
  files['LISEZ-MOI.txt'] = strToU8(`Atlas Agent — copie non chiffrée privée\n\n${conversations} conversation(s) récentes enregistrées (20 maximum).\n${omitted} conversation(s) sans images car elles étaient indisponibles ou dépassaient les limites.\nLes brouillons locaux, les pièces jointes non enregistrées et les autres données du compte ne sont pas inclus. Le raisonnement enregistré peut contenir des données sensibles. Toute personne possédant ce ZIP peut le lire sans connexion.\n`);
  check(); return {bytes:zipSync(files,{level:6}),omitted,conversations};
}
export function downloadAgentDataArchive(bytes:Uint8Array): void {
  const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/zip'}));
  try { const a=document.createElement('a'); a.href=url; a.download='atlas-agent-donnees.zip'; document.body.appendChild(a); try { a.click(); } finally { a.remove(); } }
  finally { window.setTimeout(()=>URL.revokeObjectURL(url),60_000); }
}
