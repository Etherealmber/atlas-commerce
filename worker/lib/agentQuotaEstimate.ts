import { AgentQuotaUnavailable } from './agentQuotaSupabase';

/** Beta estimate, NOT a provider token count or a strict upper bound. Counts the
 * UTF-8 JSON envelope (including tools/history) at two bytes per token, excludes
 * base64 image bytes, adds Groq's documented 2048 tokens per Qwen image and the
 * requested maximum output. Usage is reconciled with the provider afterwards. */
export function estimateAgentRound(request: { model: string; body: string }, additionalTextModels: readonly string[] = []): number {
  if (!['qwen/qwen3.8-27b', 'openai/gpt-oss-safeguard-20b', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b', ...additionalTextModels].includes(request.model) || typeof request.body !== 'string' || request.body.length > 6_000_000) throw new AgentQuotaUnavailable('configuration');
  let body: any;
  try { body = JSON.parse(request.body); } catch { throw new AgentQuotaUnavailable('configuration'); }
  if (!body || body.model !== request.model || !Array.isArray(body.messages) || !Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > 4096) throw new AgentQuotaUnavailable('configuration');
  let images = 0;
  const envelope = JSON.stringify(body, (key, value) => {
    if (key === 'url' && typeof value === 'string' && value.startsWith('data:image/')) { images++; return '[image]'; }
    return value;
  });
  if (images > 3 || (images > 0 && request.model !== 'qwen/qwen3.8-27b')) throw new AgentQuotaUnavailable('configuration');
  const estimate = Math.ceil(new TextEncoder().encode(envelope).length / 2) + images * 2048 + body.max_tokens + 256;
  if (!Number.isSafeInteger(estimate) || estimate > 40000) throw new AgentQuotaUnavailable('configuration');
  return estimate;
}
