import { describe, expect, it, vi } from 'vitest';
import { groqChat, groqChatWithTools, groqChatStreamWithTools } from '../lib/assist';

describe('Agent reasoning effort', () => {
  for (const model of ['qwen/qwen3.8-27b', 'openai/gpt-oss-20b']) {
    it(`passes the chosen effort to ${model} in buffered and tool calls`, async () => {
      const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ model, choices: [{ message: { content: 'Done' } }] }), { status: 200 }));
      await groqChat({ apiKey: 'test', model, system: 'system', message: 'hello', reasoningEffort: 'high', fetchImpl: fetchImpl as typeof fetch });
      await groqChatWithTools({ apiKey: 'test', model, system: 'system', message: 'hello', reasoningEffort: 'high', tools: [], executor: async () => ({ ok: true }), fetchImpl: fetchImpl as typeof fetch });
      for (const [, init] of fetchImpl.mock.calls as unknown as [string, RequestInit][]) {
        const body = JSON.parse(String(init.body));
        expect(body.reasoning_effort).toBe('high');
        if (model.startsWith('openai/')) { expect(body.include_reasoning).toBe(false); expect(body).not.toHaveProperty('reasoning_format'); }
        else { expect(body.reasoning_format).toBe('hidden'); expect(body).not.toHaveProperty('include_reasoning'); }
      }
    });
  }
  it('uses GPT-OSS parameters in the streaming path too', async () => {
    const fetchImpl = vi.fn(async () => new Response('data: {"choices":[{"delta":{"content":"Done"}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }));
    await groqChatStreamWithTools({ apiKey: 'test', model: 'openai/gpt-oss-120b', system: 's', message: 'm', reasoningEffort: 'medium', tools: [], executor: async () => ({ ok: true }), onToken: () => {}, fetchImpl: fetchImpl as typeof fetch });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ reasoning_effort: 'medium', include_reasoning: false });
    expect(body).not.toHaveProperty('reasoning_format');
  });
  it('uses non-reasoning mode for the fastest Qwen choice, but a supported low setting for GPT-OSS', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Done' } }] }), { status: 200 }));
    for (const model of ['qwen/qwen3.8-27b', 'openai/gpt-oss-20b']) {
      await groqChat({ apiKey: 'test', model, system: 's', message: 'm', reasoningEffort: 'none', fetchImpl: fetchImpl as typeof fetch });
    }
    const calls = fetchImpl.mock.calls as unknown as [string, RequestInit][];
    expect(JSON.parse(String(calls[0][1].body)).reasoning_effort).toBe('none');
    expect(JSON.parse(String(calls[1][1].body)).reasoning_effort).toBe('low');
  });
  it('does not assume discovered models support reasoning controls', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Done' } }] }), { status: 200 }));
    await groqChat({ apiKey: 'test', model: 'new/model', system: 'system', message: 'hello', reasoningEffort: 'high', fetchImpl: fetchImpl as typeof fetch });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).not.toHaveProperty('reasoning_effort');
  });
});
