/** Fenced image uploads can leave unreferenced encrypted objects until
 * conversation cleanup; a failed/ambiguous upload must not be retried blindly. */
type Client = {
  getAgentThread(id: string): Promise<{ meta?: { storage?: string; version?: string | null; empty?: boolean } }>;
  uploadAgentPreviewImage(threadId: string, dataUrl: string): Promise<{ data?: { id?: unknown } }>;
};
type Capability = { storage: string; image_api: string } | null | undefined;
const THREAD = /^[a-zA-Z0-9._-]{1,80}$/;
const IMAGE = /^[a-f0-9]{32}$/;
const DATA = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

/** Caller must serialize writes, create the parent first, and CAS-save the
 * returned refs in a snapshot. This function neither saves nor sends to AI. */
export async function uploadPreviewImageReferences(client: Client, capability: Capability, threadId: string, expectedVersion: string, dataUrls: string[], sameSession: () => boolean): Promise<string[]> {
  if (!['supabase-preview', 'supabase'].includes(capability?.storage || '') || capability?.image_api !== 'experimental' || !THREAD.test(threadId) || threadId === '.' || threadId === '..' || typeof expectedVersion !== 'string' || !expectedVersion || expectedVersion.length > 128 || !Array.isArray(dataUrls) || !dataUrls.length || dataUrls.length > 4) throw new Error('Images de prévisualisation indisponibles.');
  // Reject malformed or oversized input before issuing any request. The server
  // additionally decodes and re-encodes; this client check does not decode.
  for (const value of dataUrls) {
    const match = typeof value === 'string' ? DATA.exec(value) : null;
    if (!match || match[2].length > Math.ceil(1_000_000 / 3) * 4) throw new Error('Image invalide.');
    let bytes: string;
    try { bytes = atob(match[2]); } catch { throw new Error('Image invalide.'); }
    if (bytes.length > 1_000_000 || btoa(bytes) !== match[2]) throw new Error('Image invalide.');
  }
  const checkSession = () => { if (!sameSession()) throw new Error('La session a changé.'); };
  const checkSnapshot = async () => {
    checkSession();
    const snapshot = await client.getAgentThread(threadId);
    checkSession();
    if (snapshot.meta?.storage !== capability?.storage || snapshot.meta.empty || snapshot.meta.version !== expectedVersion) throw new Error('La conversation a changé ou est indisponible.');
  };
  await checkSnapshot();
  const ids: string[] = [];
  for (const dataUrl of dataUrls) {
    checkSession();
    const result = await client.uploadAgentPreviewImage(threadId, dataUrl);
    checkSession();
    const id = result.data?.id;
    if (typeof id !== 'string' || !IMAGE.test(id) || ids.includes(id)) throw new Error('Confirmation d’image invalide.');
    ids.push(id);
  }
  await checkSnapshot();
  return ids;
}
