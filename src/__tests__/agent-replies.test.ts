import { expect, it } from 'vitest';
import { findReplyTarget, replyExcerpt } from '../lib/agentReplies';

it('clips long and multiline previews without splitting emoji', () => {
 const text = '😀'.repeat(100) + '\nlast';
 expect(Array.from(replyExcerpt(text))).toHaveLength(91);
 expect(replyExcerpt(' un \n deux ')).toBe('un deux');
});
it('uses persisted IDs even for identical messages, but never jumps to a deleted or later target', () => {
 const messages = [{role:'user' as const,text:'same',messageId:'one'}, {role:'user' as const,text:'same',messageId:'two'}, {role:'user' as const,text:'later',messageId:'three'}];
 expect(findReplyTarget(messages,{role:'user',text:'same',targetId:'two'},2)).toBe(1);
 expect(findReplyTarget(messages,{role:'user',text:'same',targetId:'deleted'},2)).toBe(-1);
 expect(findReplyTarget(messages,{role:'user',text:'later',targetId:'three'},2)).toBe(-1);
 expect(findReplyTarget(messages,{role:'user',text:'same'},2)).toBe(-1);
 expect(findReplyTarget(messages,{role:'user',text:'same'},1)).toBe(0);
});
