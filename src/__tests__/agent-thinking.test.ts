import { expect, it } from 'vitest';
import { pickThinkingLabel } from '../lib/agentThinking';
it('uses translated Claude-style words and weighted rare and hard variants', () => {
  expect(pickThinkingLabel(false, 'en', () => 0)).toBe('Flibbertigibbeting');
  expect(pickThinkingLabel(false, 'en', () => .02)).toBe('Booping');
  expect(pickThinkingLabel(true, 'en', () => .1)).toBe('Cerebrating');
  expect(pickThinkingLabel(true, 'fr', () => .1)).toBe('Cogitation intense');
  expect(pickThinkingLabel(true, 'ar', () => .1)).toBe('تفكير مكثّف');
  expect(pickThinkingLabel(false, 'en', () => .1)).not.toBe('Cerebrating');
});
