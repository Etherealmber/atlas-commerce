/** Validate and normalize model-bound images without persisting originals. */
import { normalizeAgentPreviewImage } from '../../experiments/agent-storage/imageCodec';

export type AgentChatImages = { ok: true; images: string[] } | { ok: false; code: 'AGENT_IMAGE_LIMIT' | 'AGENT_IMAGE_INVALID' };
export async function prepareAgentChatImages(input: unknown): Promise<AgentChatImages> {
  if (input == null) return { ok: true, images: [] };
  if (!Array.isArray(input)) return { ok: false, code: 'AGENT_IMAGE_INVALID' };
  if (input.length > 3) return { ok: false, code: 'AGENT_IMAGE_LIMIT' };
  if (input.some(value => typeof value !== 'string' || value.length > 1_333_358)) return { ok: false, code: 'AGENT_IMAGE_INVALID' };
  try {
    const images: string[] = [];
    // Sequential decoding keeps peak memory bounded across multiple images.
    for (const value of input) images.push(await normalizeAgentPreviewImage(value));
    return { ok: true, images };
  } catch { return { ok: false, code: 'AGENT_IMAGE_INVALID' }; }
}
