// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { downloadAgentConversation, formatAgentConversation } from '../lib/agentConversationExport';

describe('Agent visible conversation export', () => {
  it('produces plain text, explains exclusions and does not export streaming messages', () => {
    const text = formatAgentConversation([{ role: 'user', text: 'Bonjour <ami>' }, { role: 'assistant', text: 'Salut' }, { role: 'assistant', text: 'unfinished', streaming: true }]);
    expect(text).toContain('Bonjour <ami>'); expect(text).toContain('Salut');
    expect(text).not.toContain('unfinished'); expect(text).toContain('pièces jointes'); expect(text).toContain('non synchronisées');
    expect(() => formatAgentConversation([{ role: 'assistant', text: 'Welcome' }])).toThrow('Aucune conversation');
  });
  it('downloads a private text blob with a generic filename', () => {
    vi.useFakeTimers();
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { expect(this.download).toBe('atlas-agent-conversation.txt'); expect(this.href).toBe('blob:test'); });
    try {
      downloadAgentConversation([{ role: 'user', text: 'Private text' }]);
      expect(create).toHaveBeenCalledOnce(); expect((create.mock.calls[0][0] as Blob).type).toContain('text/plain'); expect(click).toHaveBeenCalledOnce();
      expect(revoke).not.toHaveBeenCalled(); vi.runAllTimers(); expect(revoke).toHaveBeenCalledWith('blob:test');
    } finally { vi.restoreAllMocks(); vi.useRealTimers(); }
  });
});

it('formats a bounded multi-conversation text copy without claiming a full backup', async () => {
  const { formatRecentAgentConversations } = await import('../lib/agentConversationExport');
  const text = formatRecentAgentConversations([{ title: 'Test\nInjected', messages: [{ role: 'user', text: 'Question' }] }]);
  expect(text).toContain('20 maximum'); expect(text).toContain('ne constitue pas une sauvegarde complète');
  expect(text).toContain('Test Injected'); expect(text).toContain('Question');
  expect(() => formatRecentAgentConversations([])).toThrow();
});

it('exports only validated saved inline legacy images in a bounded plaintext JSON document', async () => {
  const { formatLegacyAgentImageExport } = await import('../lib/agentConversationExport');
  const image = 'data:image/png;base64,aGVsbG8=';
  const result = JSON.parse(formatLegacyAgentImageExport([{ role: 'user', text: 'Private', images: [image], imageUrls: ['blob:local'], internal: 'hidden' }, { role: 'assistant', text: 'partial', partial: true }]));
  expect(result.format).toBe('atlas-agent-legacy-inline-images-v1'); expect(result.notice).toContain('non chiffré');
  expect(result.messages).toEqual([{ role: 'user', text: 'Private', images: [image] }]);
  expect(JSON.stringify(result)).not.toContain('blob:local'); expect(JSON.stringify(result)).not.toContain('hidden');
  expect(() => formatLegacyAgentImageExport([{ role: 'user', text: 'x', images: ['data:image/png;base64,AB=='] }])).toThrow();
  expect(() => formatLegacyAgentImageExport([{ role: 'user', text: 'x', images: ['https://example.com/image.png'] }])).toThrow();
  expect(() => formatLegacyAgentImageExport(Array.from({ length: 6 }, () => ({ role: 'user', text: 'x', images: [image, image, image, image] })))).toThrow();
});
