export type AgentReplyReference = { role: 'user' | 'assistant'; text: string; targetId?: string };
type ReplyTarget = { role: 'user' | 'assistant'; text: string; messageId?: string };

/** Bound the visible excerpt independently of the context sent to the model. */
export function replyExcerpt(text: string): string {
  const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim());
  return chars.length > 90 ? chars.slice(0, 90).join('') + '…' : chars.join('');
}

/** Never navigate to a different duplicate, deleted message or a later message. */
export function findReplyTarget(messages: ReplyTarget[], reply: AgentReplyReference, before: number): number {
  const prior = messages.slice(0, before);
  const matches = prior.flatMap((message, index) => {
    if (reply.targetId) return message.messageId === reply.targetId ? [index] : [];
    // Older saved quotes had no IDs. Navigate only when the quote uniquely matches.
    return message.role === reply.role && message.text.slice(0, 1000) === reply.text ? [index] : [];
  });
  return matches.length === 1 ? matches[0] : -1;
}
