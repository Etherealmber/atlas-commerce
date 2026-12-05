import { describe, expect, it, vi } from 'vitest';
import { groqChat, groqChatStreamWithTools } from '../lib/assist';

const jsonResponse = (message: unknown) => new Response(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
const streamResponse = (chunks: unknown[]) => new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200 });

describe('optional provider-reported reasoning', () => {
  it('requests GPT-OSS reasoning only on opt-in and keeps it separate from the answer', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse({ content: 'answer', reasoning: 'sensitive reasoning' }));
    const base = { apiKey: 'test', model: 'openai/gpt-oss-20b', reasoningEffort: 'low' as const, system: 's', message: 'm', fetchImpl: fetcher as typeof fetch };
    const off = await groqChat(base);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).include_reasoning).toBe(false);
    expect(off.reasoning).toBeUndefined();
    const on = await groqChat({ ...base, includeReasoning: true });
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body)).include_reasoning).toBe(true);
    expect(on.reply).toBe('answer'); expect(on.reasoning).toBe('sensitive reasoning');
  });
  it('uses parsed Qwen reasoning without mixing mutually exclusive options', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse({ content: 'answer', reasoning: 'thought' }));
    const base = { apiKey: 'test', model: 'qwen/qwen3.8-27b', system: 's', message: 'm', fetchImpl: fetcher as typeof fetch };
    const out = await groqChat({ ...base, reasoningEffort: 'low', includeReasoning: true });
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(body.reasoning_format).toBe('parsed'); expect(body.include_reasoning).toBeUndefined(); expect(out.reasoning).toBe('thought');
    const disabled = await groqChat({ ...base, reasoningEffort: 'none', includeReasoning: true });
    expect(disabled.reasoning).toBeUndefined();
  });
  it('collects only final-round stream reasoning and bounds it, not tool or answer text', async () => {
    const responses = [streamResponse([{ choices: [{ delta: { reasoning: 'first tool reasoning', tool_calls: [{ index: 0, id: 'c', function: { name: 'test_tool', arguments: '{}' } }] } }] }, { choices: [{ finish_reason: 'tool_calls', delta: {} }] }]), streamResponse([{ choices: [{ delta: { reasoning: 'r'.repeat(14000) } }] }, { choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] }])];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => responses.shift()!); const tokens: string[] = [];
    const out = await groqChatStreamWithTools({ apiKey: 'test', model: 'openai/gpt-oss-20b', reasoningEffort: 'low', includeReasoning: true, system: 's', message: 'm', tools: [], executor: async () => ({ ok: true }), onToken: t => tokens.push(t), fetchImpl: fetcher as typeof fetch });
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).include_reasoning).toBe(true);
    expect(out.reasoning).toBe('r'.repeat(12000)); expect(tokens).toEqual(['answer']); expect(out.reply).toBe('answer');
  });
});
