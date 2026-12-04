/** Final server replies replace their retry placeholder wherever it is in the thread. */
export function finishAgentReply<T extends { role: 'user' | 'assistant'; text: string; streaming?: boolean; variants?: string[]; variantIndex?: number }>(messages: T[], reply: T): T[] {
  let index = -1;
  messages.forEach((message, i) => { if (message.role === 'assistant' && message.streaming) index = i; });
  if (index < 0) return [...messages, reply];
  const next = [...messages];
  const variants = next[index].variants || [];
  next[index] = { ...reply, variants: [...variants, reply.text], variantIndex: variants.length };
  return next;
}

/** Preserve emitted text as explicitly unconfirmed and session-only on stream failure. */
export function failAgentReply<T extends { role: 'user' | 'assistant'; text: string; streaming?: boolean; failed?: boolean; partial?: boolean; variants?: string[]; variantIndex?: number }>(messages: T[], failure: T): T[] {
  let index = -1;
  messages.forEach((message, i) => { if (message.role === 'assistant' && message.streaming) index = i; });
  if (index < 0 || !messages[index].text.trim()) return finishAgentReply(messages, failure);
  const next = [...messages];
  next[index] = { ...next[index], streaming: false, failed: true, partial: true };
  return next;
}
