import { expect, it, vi } from 'vitest';
import { groqChat, groqChatWithTools, groqChatStreamWithTools, groqAgentWebSearch } from '../lib/assist';

it('observes every successful tool, streaming and web-search round without enforcing a quota', async () => {
  const observe = vi.fn(async () => {});
  let n = 0;
  const fetcher: typeof fetch = async () => {
    n++;
    return Response.json({ model: 'test', usage: { prompt_tokens: 10, completion_tokens: 4 }, choices: [{ message: n === 1 ? { tool_calls: [{ id: 'one', function: { name: 'x', arguments: '{}' } }] } : { content: 'ok' } }] });
  };
  await groqChatWithTools({ apiKey: 'test', model: 'test', system: 's', message: 'm', tools: [], executor: async () => ({ok: true}), fetchImpl: fetcher, usageObserver: observe });
  expect(observe).toHaveBeenCalledTimes(2);
  const stream: typeof fetch = async () => new Response('data: ' + JSON.stringify({ model:'test', choices:[{delta:{content:'done'},finish_reason:'stop'}], usage:{prompt_tokens:8,completion_tokens:3} }) + '\n\ndata: [DONE]\n\n');
  await groqChatStreamWithTools({apiKey:'test', model:'test', system:'s', message:'m', tools:[], executor:async()=>({ok:true}), onToken:()=>{}, fetchImpl:stream, usageObserver:observe});
  const search: typeof fetch = async () => Response.json({model:'openai/gpt-oss-20b',usage:{prompt_tokens:2,completion_tokens:1},choices:[{message:{content:'result'}}]});
  await groqAgentWebSearch({apiKey:'test',model:'openai/gpt-oss-20b',query:'example',fetchImpl:search,usageObserver:observe});
  expect(observe).toHaveBeenCalledTimes(4);
  expect(observe).toHaveBeenLastCalledWith({model:'openai/gpt-oss-20b',input:2,output:1,cached:null});
});

it('does not invent missing usage or block an admin if usage storage fails', async () => {
  const observe = vi.fn(async () => { throw new Error('offline'); });
  const withUsage: typeof fetch = async () => Response.json({model:'test',usage:{prompt_tokens:5,completion_tokens:1},choices:[{message:{content:'ok'}}]});
  const withoutUsage: typeof fetch = async () => Response.json({model:'test',choices:[{message:{content:'ok'}}]});
  expect((await groqChat({apiKey:'test',model:'test',system:'s',message:'m',fetchImpl:withUsage,usageObserver:observe})).reply).toBe('ok');
  expect((await groqChat({apiKey:'test',model:'test',system:'s',message:'m',fetchImpl:withoutUsage,usageObserver:observe})).reply).toBe('ok');
  expect(observe).toHaveBeenCalledTimes(1);
});
