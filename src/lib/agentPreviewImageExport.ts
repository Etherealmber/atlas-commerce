import { exportToolActivity, exportProgress, exportReasoning, type ExportTool, type SavedProgress } from './agentExportActivity';
/**
 * Isolated-preview image export preparation. This is not a complete account
 * export: callers must supply trusted image references from a saved snapshot.
 * Nothing is downloaded unless every image and the final snapshot check pass.
 */
type ImageExportClient = {
  getAgentThread(id: string): Promise<{ data?: { messages?: unknown }; meta?: { storage?: string; version?: string | null; empty?: boolean } }>;
  getAgentPreviewImage(threadId: string, imageId: string): Promise<{ data?: { data_url?: unknown } }>;
};
export type PreviewImageExport = { images: Array<{ id: string; data_url: string }> };
const THREAD = /^[a-zA-Z0-9._-]{1,80}$/;
const IMAGE = /^[a-f0-9]{32}$/;
const DATA = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/;
const MAX_IMAGES = 10;
const MAX_BYTES = 1_000_000;

/** Call only after capability negotiation and keep the selected storage mode stable. */
export async function preparePreviewImageExport(client: ImageExportClient, threadId: string, expectedVersion: string, imageIds: string[], sameSession: () => boolean, storage: 'supabase-preview' | 'supabase' = 'supabase-preview'): Promise<PreviewImageExport> {
  if (!THREAD.test(threadId) || threadId === '.' || threadId === '..' || typeof expectedVersion !== 'string' || !expectedVersion || expectedVersion.length > 128 || !Array.isArray(imageIds) || !imageIds.length || imageIds.length > MAX_IMAGES || imageIds.some(id => typeof id !== 'string' || !IMAGE.test(id)) || new Set(imageIds).size !== imageIds.length) throw new Error('Sélection d’images invalide.');
  const checkSession = () => { if (!sameSession()) throw new Error('La session a changé. Aucun fichier téléchargé.'); };
  const checkSnapshot = async () => {
    checkSession();
    const result = await client.getAgentThread(threadId);
    checkSession();
    if (result.meta?.storage !== storage || result.meta.empty || result.meta.version !== expectedVersion || !Array.isArray(result.data?.messages)) throw new Error('La conversation a changé ou est indisponible. Aucun fichier téléchargé.');
  };
  await checkSnapshot();
  const images: PreviewImageExport['images'] = [];
  for (const id of imageIds) {
    checkSession();
    const response = await client.getAgentPreviewImage(threadId, id);
    checkSession();
    const value = response.data?.data_url;
    if (typeof value !== 'string') throw new Error('Image indisponible. Aucun fichier téléchargé.');
    const match = DATA.exec(value);
    if (!match || match[2].length > Math.ceil(MAX_BYTES / 3) * 4) throw new Error('Image invalide. Aucun fichier téléchargé.');
    let bytes: string;
    try { bytes = atob(match[2]); } catch { throw new Error('Image invalide. Aucun fichier téléchargé.'); }
    if (bytes.length > MAX_BYTES || btoa(bytes) !== match[2]) throw new Error('Image invalide. Aucun fichier téléchargé.');
    images.push({ id, data_url: value });
  }
  await checkSnapshot();
  // Images are plaintext after authorized decryption. Do not persist them here.
  return { images };
}

/** Extract only explicit preview references from saved visible messages. */
export function collectPreviewImageReferences(messages: unknown, allowNoImages = false): { messages: Array<{ role: 'user' | 'assistant'; text: string; image_refs?: string[]; tools?: ExportTool[]; progress?: SavedProgress; reasoning?: string }>; ids: string[] } {
  if (!Array.isArray(messages) || messages.length > 500) throw new Error('Conversation invalide. Aucun fichier téléchargé.');
  const ids = new Set<string>();
  const visible = messages.filter((m: any) => m && !m.streaming && !m.partial && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string').map((m: any) => {
    if (m.text.length > 1_500_000) throw new Error('Conversation trop volumineuse. Aucun fichier téléchargé.');
    const tools = exportToolActivity(m.tools);
    const progress = exportProgress(m.progress);
    const reasoning = m.role === 'assistant' ? exportReasoning(m.reasoning) : undefined;
    if (m.image_refs === undefined) return { role: m.role as 'user' | 'assistant', text: m.text as string, ...(tools.length ? { tools } : {}), ...(progress ? { progress } : {}), ...(reasoning ? { reasoning } : {}) };
    if (!Array.isArray(m.image_refs) || m.image_refs.length > 4 || m.image_refs.some((id: unknown) => typeof id !== 'string' || !IMAGE.test(id))) throw new Error('Références d’images invalides. Aucun fichier téléchargé.');
    const refs: string[] = m.image_refs;
    for (const id of refs) ids.add(id);
    if (ids.size > MAX_IMAGES) throw new Error('Trop d’images. Aucun fichier téléchargé.');
    return { role: m.role as 'user' | 'assistant', text: m.text as string, ...(refs.length ? { image_refs: refs } : {}), ...(tools.length ? { tools } : {}), ...(progress ? { progress } : {}), ...(reasoning ? { reasoning } : {}) };
  });
  if (!visible.some(m => m.role === 'user') || (!allowNoImages && !ids.size)) throw new Error('Aucune image référencée dans cette conversation.');
  return { messages: visible, ids: [...ids] };
}
