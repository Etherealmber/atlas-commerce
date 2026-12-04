import { expect, it } from 'vitest';
import { pickThinkingLabel } from '../lib/agentThinking';
it('uses weighted rare messages and adds hard-mode messages', () => {
  expect(pickThinkingLabel(false, () => 0)).toBe('Une licorne vérifie les calculs');
  expect(pickThinkingLabel(false, () => .02)).toBe('Je consulte la recette secrète');
  expect(pickThinkingLabel(true, () => .1)).toBe('Je plonge plus profondément');
  expect(pickThinkingLabel(false, () => .1)).not.toBe('Je plonge plus profondément');
});
