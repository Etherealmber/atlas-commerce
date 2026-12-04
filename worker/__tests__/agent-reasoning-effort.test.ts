import { describe, expect, it, vi } from 'vitest';
import { groqChat, groqChatWithTools } from '../lib/assist';

describe('Agent reasoning effort', () => {
  for (const model of ['qwen/qwen3.8-27b', 'openai/gpt-oss-20b']) {
    it(`passes the chosen effort to ${model} in buffered and tool calls`, async () => {
      const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ model, choices: [{ message: { content: 'Done' } }] }), { status: 200 }));
      await groqChat({ apiKey: 'test', model, system: 'system', message: 'hello', reasoningEffort: 'high', fetchImpl: fetchImpl as typeof fetch });
      await groqChatWithTools({ apiKey: 'test', model, system: 'system', message: 'hello', reasoningEffort: 'high', tools: [], executor: async () => ({ ok: true }), fetchImpl: fetchImpl as typeof fetch });
      for (const [, init] of fetchImpl.mock.calls as unknown as [string, RequestInit][]) expect(JSON.parse(String(init.body))).toMatchObject({ reasoning_effort: 'high', reasoning_format: 'hidden' });
    });
  }
  it('does not assume discovered models support reasoning controls', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Done' } }] }), { status: 200 }));
    await groqChat({ apiKey: 'test', model: 'new/model', system: 'system', message: 'hello', reasoningEffort: 'high', fetchImpl: fetchImpl as typeof fetch });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).not.toHaveProperty('reasoning_effort');
  });
});
