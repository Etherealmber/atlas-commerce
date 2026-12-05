/** Validate and normalize model-bound images without persisting originals. */
import { AgentImageInvalid, normalizeAgentPreviewImage, type AgentImageReason } from '../../experiments/agent-storage/imageCodec';

export type AgentChatImages = { ok: true; images: string[] } | { ok: false; code: 'AGENT_IMAGE_LIMIT' | 'AGENT_IMAGE_INVALID' | 'AGENT_IMAGE_PROCESSING_UNAVAILABLE'; reason?: AgentImageReason };
export async function prepareAgentChatImages(input: unknown): Promise<AgentChatImages> {
  if (input == null) return { ok: true, images: [] };
  if (!Array.isArray(input)) return { ok: false, code: 'AGENT_IMAGE_INVALID', reason: 'format' };
  if (input.length > 3) return { ok: false, code: 'AGENT_IMAGE_LIMIT' };
  if (input.some(value => typeof value !== 'string')) return { ok: false, code: 'AGENT_IMAGE_INVALID', reason: 'format' };
  if (input.some(value => value.length > 1_333_358)) return { ok: false, code: 'AGENT_IMAGE_INVALID', reason: 'bytes' };
  try {
    const images: string[] = [];
    // Sequential decoding keeps peak memory bounded across multiple images.
    for (const value of input) images.push(await normalizeAgentPreviewImage(value));
    return { ok: true, images };
  } catch (error) {
    const reason = error instanceof AgentImageInvalid ? error.reason : 'encoder';
    console.warn('[agent-image-chat]', { reason }); // no image, account, prompt, URLs or secrets
    return { ok: false, code: reason === 'encoder' ? 'AGENT_IMAGE_PROCESSING_UNAVAILABLE' : 'AGENT_IMAGE_INVALID', reason };
  }
}

/** Stable, non-sensitive diagnostics help distinguish rejected images from runtime failures. */
export function agentImageFailure(result: Extract<AgentChatImages, { ok: false }>) {
  const labels: Partial<Record<AgentImageReason, string>> = { format: 'format', bytes: 'taille ou encodage', dimensions: 'dimensions ou en-tête', container: 'structure ou animation', decode: 'décodage', encode_size: 'taille après conversion', encoder: 'conversion indisponible' };
  return { success: false, code: result.code, error: result.code === 'AGENT_IMAGE_LIMIT' ? 'Trois images maximum par demande.' : result.code === 'AGENT_IMAGE_PROCESSING_UNAVAILABLE' ? 'Traitement des images temporairement indisponible (conversion).' : `Image refusée (${labels[result.reason || 'format']}).`, ...(result.reason ? { diagnostic: { reason: result.reason } } : {}) };
}
